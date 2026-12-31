/**
 * Date and time formats (Tabular Data Model §Formats for dates and times):
 * the UAX 35 date field symbols the specification requires (`yyyy`, `MM`,
 * `M`, `dd`, `d`, `HH`, `mm`, `ss`, `S…`, `X…`, `x…`), compiled to a matcher
 * that yields the XML Schema lexical form.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Option from 'effect/Option';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';

type Field = 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second' | 'fraction' | 'tz';

interface Token {
  readonly field: Option.Option<Field>;
  readonly source: string;
}

/**
 * A compiled date/time pattern.
 *
 * @internal
 */
export interface DatePattern {
  readonly regex: RegExp;
  readonly fields: ReadonlyArray<Field>;
  readonly hasDate: boolean;
  readonly hasTime: boolean;
}

/** Timezone offsets by marker length (`x`, `xx`, `xxx`); `X…` also allows `Z`. */
const TZ_OFFSETS = ['[+-]\\d{2}(?:\\d{2})?', '[+-]\\d{4}', '[+-]\\d{2}:\\d{2}'];

const field = (value: Field, source: string): Option.Option<Token> =>
  Option.some({ field: Option.some(value), source: `(${source})` });

const tzOffset = (count: number, allowZ: boolean): Option.Option<Token> =>
  Option.flatMap(Array.get(TZ_OFFSETS, count - 1), (offset) =>
    field('tz', allowZ ? `Z|${offset}` : offset),
  );

const tokenize = (pattern: string): ReadonlyArray<string> => pattern.match(/(.)\1*/gu) ?? [];

/** A field symbol of exactly `count` letters (`yyyy`, `HH`, …). */
const exactly =
  (count: number, value: Field, source: string) =>
  (length: number): Option.Option<Token> =>
    length === count ? field(value, source) : Option.none();

/** A one- or two-letter numeric field (`M` / `MM`, `d` / `dd`). */
const oneOrTwo =
  (value: Field) =>
  (length: number): Option.Option<Token> =>
    length > 2 ? Option.none() : field(value, length === 2 ? '\\d{2}' : '\\d{1,2}');

/** The field symbols this implementation recognises, by letter. */
const symbols: Readonly<Record<string, (length: number) => Option.Option<Token>>> = {
  y: exactly(4, 'year', '\\d{4}'),
  M: oneOrTwo('month'),
  d: oneOrTwo('day'),
  H: exactly(2, 'hour', '\\d{2}'),
  m: exactly(2, 'minute', '\\d{2}'),
  s: exactly(2, 'second', '\\d{2}'),
  S: (length) => field('fraction', `\\d{1,${length}}`),
  X: (length) => tzOffset(length, true),
  x: (length) => tzOffset(length, false),
};

const literal = (run: string): Option.Option<Token> =>
  /^[-/.: T]+$/.test(run)
    ? Option.some({ field: Option.none(), source: run.replace(/[.]/g, '\\.') })
    : Option.none();

const compileToken = (run: string): Option.Option<Token> =>
  Option.match(Record.get(symbols, run.charAt(0)), {
    onNone: () => literal(run),
    onSome: (symbol) => symbol(run.length),
  });

/**
 * Compiles a date/time pattern; `None` when it uses a symbol this
 * implementation does not recognise.
 *
 * @internal
 */
export const compile = (pattern: string): Option.Option<DatePattern> => {
  const tokens = Array.map(tokenize(pattern), compileToken);
  if (!Array.every(tokens, Option.isSome) || !Array.isReadonlyArrayNonEmpty(tokens))
    return Option.none();
  const compiled = Array.getSomes(tokens);
  const fields = Array.getSomes(Array.map(compiled, (token) => token.field));
  const has = (value: Field) => Array.contains(fields, value);
  const hasDate = has('year') || has('month') || has('day');
  const hasTime = has('hour') || has('minute') || has('second');
  if (Array.length(Array.dedupe(fields)) !== Array.length(fields)) return Option.none();
  if (has('fraction') && !has('second')) return Option.none();
  return Option.some({
    regex: new RegExp(
      `^${Array.join(
        Array.map(compiled, (token) => token.source),
        '',
      )}$`,
      'u',
    ),
    fields,
    hasDate,
    hasTime,
  });
};

const pad = (text: string, count: number): string => text.padStart(count, '0');

const timezone = (tz: string): string => {
  if (tz === 'Z') return 'Z';
  const sign = tz.charAt(0);
  const digits = tz.slice(1).replace(':', '');
  const hh = digits.slice(0, 2);
  const mm = digits.length > 2 ? digits.slice(2, 4) : '00';
  return `${sign}${hh}:${mm}`;
};

const daysInMonth = (year: number, month: number): number =>
  month === 2
    ? (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
      ? 29
      : 28
    : [4, 6, 9, 11].includes(month)
      ? 30
      : 31;

interface Fields {
  readonly date: string;
  readonly time: string;
  readonly tz: string;
}

const fieldsOf = (match: RegExpExecArray, pattern: DatePattern): Fields => {
  const values = Array.map(
    pattern.fields,
    (value, index) => [value, match[index + 1] ?? ''] as const,
  );
  const get = (innerField: Field, otherwise: string): string =>
    Option.getOrElse(
      Option.map(
        Array.findFirst(values, ([group]) => group === innerField),
        ([, value]) => value,
      ),
      () => otherwise,
    );
  const fraction = get('fraction', '');
  const tz = get('tz', '');
  return {
    date: `${get('year', '')}-${pad(get('month', ''), 2)}-${pad(get('day', ''), 2)}`,
    time: `${get('hour', '00')}:${get('minute', '00')}:${get('second', '00')}${fraction === '' ? '' : `.${fraction}`}`,
    tz: tz === '' ? '' : timezone(tz),
  };
};

const validDate = (date: string): boolean => {
  const [yValue = 0, mo = 0, delta = 0] = Array.map(date.split('-'), Number);
  return mo >= 1 && mo <= 12 && delta >= 1 && delta <= daysInMonth(yValue, mo);
};

const validTime = (time: string): boolean => {
  const [step = 0, mi = 0, start = 0] = Array.map(time.split(':'), Number);
  return step <= 23 && mi <= 59 && start < 60;
};

const lexicalFor = (
  fields: Fields,
  pattern: DatePattern,
  base: string,
): Result.Result<string, string> => {
  if (base === 'date')
    return pattern.hasDate ? Result.succeed(fields.date + fields.tz) : Result.fail('has no date');
  if (base === 'time')
    return pattern.hasTime ? Result.succeed(fields.time + fields.tz) : Result.fail('has no time');
  if (!pattern.hasDate) return Result.fail('has no date');
  if (base === 'dateTimeStamp' && fields.tz === '') return Result.fail('has no timezone');
  return Result.succeed(`${fields.date}T${fields.time}${fields.tz}`);
};

/**
 * Matches a cell string against a compiled pattern and returns the XML Schema
 * lexical form for the base datatype (`date`, `time`, `dateTime` or
 * `dateTimeStamp`).
 *
 * @internal
 */
export const parse = (
  text: string,
  pattern: DatePattern,
  base: string,
): Result.Result<string, string> =>
  Option.match(Option.fromNullishOr(pattern.regex.exec(text)), {
    onNone: () => Result.fail('does not match the format'),
    onSome: (match) => {
      const fields = fieldsOf(match, pattern);
      if (pattern.hasDate && !validDate(fields.date)) return Result.fail('is not a valid date');
      if (pattern.hasTime && !validTime(fields.time)) return Result.fail('is not a valid time');
      return lexicalFor(fields, pattern, base);
    },
  });

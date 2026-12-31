/**
 * Numeric formats (Tabular Data Model §Formats for numeric types): the UAX 35
 * number-pattern subset (`0`, `#`, the decimal and group characters, `E`,
 * `+`, `-`, `%` and `‰`), the pattern-less grouped form, and the decimal
 * arithmetic that applies percent and per-mille signs.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';

/**
 * A parsed number format pattern.
 *
 * @internal
 */
export interface Pattern {
  readonly prefix: string;
  readonly suffix: string;
  /** Minimum integer digits (the `0`s of the integer part). */
  readonly minInt: number;
  /** Primary and secondary grouping sizes, if the integer part is grouped. */
  readonly grouping: Option.Option<readonly [number, number]>;
  readonly minFrac: number;
  readonly maxFrac: number;
  /** The fraction's grouping size, if it is grouped. */
  readonly fracGrouping: Option.Option<number>;
  readonly hasDecimal: boolean;
  /** Minimum exponent digits, if the pattern has an exponent. */
  readonly exponent: Option.Option<number>;
}

/**
 * A numeric format: an optional pattern and the decimal and group characters.
 *
 * @internal
 */
export interface NumberFormat {
  readonly pattern: Option.Option<Pattern>;
  readonly decimalChar: string;
  readonly groupChar: Option.Option<string>;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const count = (text: string, character: string): number =>
  Array.length(Array.filter(globalThis.Array.from(text), (item) => item === character));

/** Primary and secondary grouping sizes of a grouped integer pattern (`#,##,#00` → 3, 2). */
const integerGrouping = (
  segments: ReadonlyArray<string>,
): Option.Option<Option.Option<readonly [number, number]>> =>
  Array.match(Array.reverse(segments), {
    onEmpty: () => Option.some(Option.none()),
    onNonEmpty: ([primary, ...rest]) =>
      Array.match(rest, {
        onEmpty: () => Option.some(Option.none()),
        onNonEmpty: ([secondary, ...others]) => {
          const size = Array.isReadonlyArrayNonEmpty(others) ? secondary.length : primary.length;
          return primary === '' || size === 0
            ? Option.none()
            : Option.some(Option.some([primary.length, size] as const));
        },
      }),
  });

/** The grouping size of a grouped fraction pattern (`0.0#,#` → 2). */
const fractionGrouping = (segments: ReadonlyArray<string>): Option.Option<Option.Option<number>> =>
  Array.match(segments, {
    onEmpty: () => Option.some(Option.none()),
    onNonEmpty: ([first, ...rest]) =>
      !Array.isReadonlyArrayNonEmpty(rest)
        ? Option.some(Option.none())
        : first === ''
          ? Option.none()
          : Option.some(Option.some(first.length)),
  });

/** Whether `#`s precede the `0`s of the integer part and follow those of the fraction. */
const wellOrdered = (int: string, frac: string): boolean =>
  !/0[^0]*#/.test(int) && !/#[^#]*0/.test(frac);

/**
 * Parses a number format pattern; `None` when it uses anything this
 * implementation does not recognise.
 *
 * @internal
 */
export const parsePattern = (
  pattern: string,
  decimalChar: string,
  groupChar: string,
): Option.Option<Pattern> => {
  const escapeText = escape(groupChar);
  const re = new RegExp(
    `^([+\\-%‰]*)([#0${escapeText}]*[#0])(?:${escape(decimalChar)}([#0${escapeText}]*))?(?:E(\\+?)([#0]+))?([%‰]*)$`,
    'u',
  );
  return Option.flatMap(Option.fromNullishOr(re.exec(pattern)), (match) => {
    const int = match[2] ?? '';
    const frac = Option.fromNullishOr(match[3]);
    const fracText = Option.getOrElse(frac, () => '');
    const fracDigits = digitsOf(fracText, groupChar);
    const affixes = (match[1] ?? '') + (match[6] ?? '');
    if (!wellOrdered(digitsOf(int, groupChar), fracDigits)) return Option.none();
    if (count(affixes, '%') + count(affixes, '‰') > 1) return Option.none();
    return Option.map(
      Option.all([
        integerGrouping(int.split(groupChar)),
        fractionGrouping(Option.isSome(frac) ? fracText.split(groupChar) : []),
      ]),
      ([grouping, fracGrouping]): Pattern => ({
        prefix: match[1] ?? '',
        suffix: match[6] ?? '',
        minInt: count(int, '0'),
        grouping,
        minFrac: count(fracDigits, '0'),
        maxFrac: fracDigits.length,
        fracGrouping,
        hasDecimal: Option.isSome(frac),
        exponent: Option.map(Option.fromNullishOr(match[5]), (entry) => count(entry, '0')),
      }),
    );
  });
};

/**
 * The parts of a number read from a cell.
 *
 * @internal
 */
export interface Parsed {
  /** The lexical form, with group characters removed and a `.` decimal point. */
  readonly lexical: string;
  readonly hasDecimal: boolean;
  readonly hasExponent: boolean;
  readonly special: boolean;
}

const checkIntegerGrouping = (
  int: string,
  groupChar: string,
  grouping: Option.Option<readonly [number, number]>,
): boolean => {
  const groups = int.split(groupChar);
  const ungrouped = !int.includes(groupChar);
  return Option.match(grouping, {
    onNone: () => ungrouped,
    onSome: ([primary, secondary]) => {
      if (ungrouped) return int.length <= primary;
      const reversed = Array.reverse(groups);
      const last = Array.length(reversed) - 1;
      return Array.every(reversed, (group, index) => {
        const size = index === 0 ? primary : secondary;
        return index === last ? group !== '' && group.length <= size : group.length === size;
      });
    },
  });
};

const checkFractionGrouping = (
  frac: string,
  groupChar: string,
  grouping: Option.Option<number>,
): boolean => {
  const groups = frac.split(groupChar);
  return Option.match(grouping, {
    onNone: () => !frac.includes(groupChar),
    onSome: (size) =>
      Array.every(groups, (group, index) =>
        index === Array.length(groups) - 1
          ? group !== '' && group.length <= size
          : group.length === size,
      ),
  });
};

const digitsOf = (text: string, groupChar: string): string => text.split(groupChar).join('');

/**
 * Shifts the decimal point of a decimal lexical form `places` to the left
 * (dividing by 10^places), returning a canonical decimal.
 *
 * @internal
 */
export const shiftDecimal = (lexical: string, places: number): string => {
  const negative = lexical.startsWith('-');
  const unsigned = lexical.replace(/^[+-]/, '');
  const [int = '', frac = ''] = unsigned.split('.');
  const padded = int.padStart(places + 1, '0');
  const newInt = padded.slice(0, padded.length - places).replace(/^0+(?=\d)/, '');
  const newFrac = (padded.slice(padded.length - places) + frac).replace(/0+$/, '');
  const body = newFrac === '' ? newInt : `${newInt}.${newFrac}`;
  return negative && /[1-9]/.test(body) ? `-${body}` : body;
};

const SPECIAL = /^(?:NaN|INF|-INF)$/;

interface Parts {
  readonly sign: string;
  readonly int: string;
  readonly frac: Option.Option<string>;
  readonly exp: Option.Option<string>;
}

/** The checks a number read with a pattern must pass, each failing with a reason. */
const patternChecks: ReadonlyArray<
  (parts: Parts, pattern: Pattern, g: string) => Option.Option<string>
> = [
  ({ int, frac }) =>
    int === '' && Option.isNone(frac) ? Option.some('does not match the pattern') : Option.none(),
  ({ int }, _, text) =>
    int.endsWith(text) || int.includes(text + text)
      ? Option.some('does not match the pattern')
      : Option.none(),
  ({ int }, pattern, text) =>
    checkIntegerGrouping(int, text, pattern.grouping)
      ? Option.none()
      : Option.some('does not match the grouping of the pattern'),
  ({ int }, pattern, text) =>
    digitsOf(int, text).length < pattern.minInt
      ? Option.some('has fewer integer digits than the pattern')
      : Option.none(),
  ({ frac }, pattern) =>
    Option.isSome(frac) && !pattern.hasDecimal
      ? Option.some('has a fraction the pattern does not allow')
      : Option.none(),
  ({ frac }, pattern, text) =>
    Option.exists(
      frac,
      (field) =>
        digitsOf(field, text).length > pattern.maxFrac ||
        !checkFractionGrouping(field, text, pattern.fracGrouping),
    )
      ? Option.some('does not match the fraction of the pattern')
      : Option.none(),
  ({ frac }, pattern, text) =>
    digitsOf(
      Option.getOrElse(frac, () => ''),
      text,
    ).length < pattern.minFrac
      ? Option.some('has fewer fraction digits than the pattern')
      : Option.none(),
  ({ exp }, pattern) =>
    Option.match(pattern.exponent, {
      onNone: () =>
        Option.isSome(exp)
          ? Option.some('has an exponent the pattern does not allow')
          : Option.none(),
      onSome: (min) =>
        Option.exists(exp, (entry) => entry.replace(/^[+-]/, '').length >= min)
          ? Option.none()
          : Option.some('does not have the exponent digits of the pattern'),
    }),
];

const partsOf = (body: string, format: NumberFormat, text: string): Option.Option<Parts> => {
  const re = new RegExp(
    `^([+-]?)(\\d[\\d${escape(text)}]*)?(?:${escape(format.decimalChar)}([\\d${escape(text)}]*))?(?:E([+-]?\\d+))?$`,
    'u',
  );
  return Option.map(Option.fromNullishOr(re.exec(body)), (match) => ({
    sign: match[1] ?? '',
    int: match[2] ?? '',
    frac: Option.fromNullishOr(match[3]),
    exp: Option.fromNullishOr(match[4]),
  }));
};

const parseWithPattern = (
  text: string,
  format: NumberFormat,
  pattern: Pattern,
): Result.Result<Parsed, string> => {
  const orElse = Option.getOrElse(format.groupChar, () => ',');
  const prefix = pattern.prefix.replace(/[+-]/g, '');
  const suffix = pattern.suffix;
  const parts =
    text.startsWith(prefix) && text.endsWith(suffix)
      ? partsOf(text.slice(prefix.length, text.length - suffix.length), format, orElse)
      : Option.none();
  return Option.match(parts, {
    onNone: () => Result.fail('does not match the pattern'),
    onSome: (part) =>
      Option.match(
        Array.findFirst(patternChecks, (check) => Option.isSome(check(part, pattern, orElse))).pipe(
          Option.flatMap((check) => check(part, pattern, orElse)),
        ),
        {
          onSome: Result.fail,
          onNone: () =>
            Result.succeed(
              finish(
                part.sign,
                digitsOf(part.int, orElse),
                Option.map(part.frac, (field) => digitsOf(field, orElse)),
                part.exp,
                text,
              ),
            ),
        },
      ),
  });
};

const finish = (
  sign: string,
  int: string,
  frac: Option.Option<string>,
  exp: Option.Option<string>,
  text: string,
): Parsed => {
  const mantissa = `${sign}${int === '' ? '0' : int}${Option.match(frac, { onNone: () => '', onSome: (field) => `.${field}` })}`;
  const plain = Option.match(exp, {
    onNone: () => mantissa,
    onSome: (entry) => `${mantissa}e${entry}`,
  });
  const percent = text.includes('%');
  const permille = text.includes('‰');
  const lexical =
    percent || permille
      ? Option.isNone(exp)
        ? shiftDecimal(mantissa, percent ? 2 : 3)
        : String(Number(plain) / (percent ? 100 : 1000))
      : plain;
  return {
    lexical,
    hasDecimal: Option.isSome(frac),
    hasExponent: Option.isSome(exp),
    special: false,
  };
};

const parseWithoutPattern = (text: string, format: NumberFormat): Result.Result<Parsed, string> => {
  if (SPECIAL.test(text))
    return Result.succeed({ lexical: text, hasDecimal: false, hasExponent: false, special: true });
  const orUndefined = Option.getOrUndefined(format.groupChar);
  const decimalChar = format.decimalChar;
  const groupClass = orUndefined === undefined ? '' : escape(orUndefined);
  const re = new RegExp(
    `^([+-]?)(\\d(?:\\d|${orUndefined === undefined ? '(?!)' : groupClass})*)?(?:${escape(decimalChar)}(\\d+))?(?:[Ee]([+-]?\\d+))?([%‰]?)$`,
    'u',
  );
  const match = re.exec(text);
  if (match === null || (match[2] === undefined && match[3] === undefined))
    return Result.fail('is not a number');
  const int = match[2] ?? '';
  if (
    orUndefined !== undefined &&
    (int.includes(orUndefined + orUndefined) || int.endsWith(orUndefined))
  )
    return Result.fail('contains consecutive group characters');
  return Result.succeed(
    finish(
      match[1] ?? '',
      orUndefined === undefined ? int : digitsOf(int, orUndefined),
      Option.fromNullishOr(match[3]),
      Option.fromNullishOr(match[4]),
      text,
    ),
  );
};

/**
 * Parses a cell string with a numeric format.
 *
 * @internal
 */
export const parse = (text: string, format: NumberFormat): Result.Result<Parsed, string> =>
  Option.match(format.pattern, {
    onNone: () => parseWithoutPattern(text, format),
    onSome: (pattern) =>
      SPECIAL.test(text)
        ? Result.succeed({ lexical: text, hasDecimal: false, hasExponent: false, special: true })
        : parseWithPattern(text, format, pattern),
  });

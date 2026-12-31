/**
 * The value spaces of the datatypes `Entailment` recognises. Unlike
 * `Xsd.toValue`, which serves arithmetic and comparison, a value here is a
 * text that is the same for two literals exactly when they denote the same
 * value: `+0` and `-0`, or one instant in two timezones, are equal in XSD but
 * not identical.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Match from 'effect/Match';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import type * as Schema from 'effect/Schema';
import * as Term from '../Term.ts';
import { rdf, xsd } from '../Vocab.ts';
import * as Xsd from '../Xsd.ts';
import { parse } from './json.ts';
import { isValidText } from './xmlChars.ts';

/**
 * A literal's value: the value space of its primitive datatype, and which
 * value of it.
 *
 * @internal
 */
export interface Value {
  readonly space: string;
  readonly text: string;
}

const DECIMAL = xsd.decimal.value;
const STRING = xsd.string.value;
const DATE_TIME = xsd.dateTime.value;
const DURATION = xsd.duration.value;

// Beyond every finite bound of the XSD integer types.
const HUGE = '36893488147419103232';

/**
 * Values of each datatype that tell it from the datatypes sharing its value
 * space: one lies outside each datatype that does not contain it, and one
 * inside each that overlaps it. For the integer types that takes the least
 * and greatest value.
 */
const samples: Readonly<Record<string, ReadonlyArray<string>>> = {
  decimal: [`-${HUGE}`, '0.5', HUGE],
  integer: [`-${HUGE}`, HUGE],
  long: ['-9223372036854775808', '9223372036854775807'],
  int: ['-2147483648', '2147483647'],
  short: ['-32768', '32767'],
  byte: ['-128', '127'],
  unsignedLong: ['0', '18446744073709551615'],
  unsignedInt: ['0', '4294967295'],
  unsignedShort: ['0', '65535'],
  unsignedByte: ['0', '255'],
  positiveInteger: ['1', HUGE],
  nonNegativeInteger: ['0', HUGE],
  negativeInteger: [`-${HUGE}`, '-1'],
  nonPositiveInteger: [`-${HUGE}`, '0'],
  string: ['\n'],
  normalizedString: [' '],
  token: ['a b'],
  NMTOKEN: ['1', 'a'],
  Name: [':', 'a'],
  NCName: ['_', 'a'],
  language: ['a'],
  boolean: ['true', 'false'],
  double: ['0'],
  float: ['0'],
  dateTime: ['2000-01-01T00:00:00'],
  dateTimeStamp: ['2000-01-01T00:00:00Z'],
  date: ['2000-01-01'],
  time: ['00:00:00'],
  gYear: ['2000'],
  gYearMonth: ['2000-01'],
  gMonth: ['--01'],
  gMonthDay: ['--01-01'],
  gDay: ['---01'],
  duration: ['P1MT1S'],
  yearMonthDuration: ['P0M', 'P1M'],
  dayTimeDuration: ['PT0S', 'PT1S'],
  hexBinary: [''],
  base64Binary: [''],
  anyURI: [''],
};

const witnessed: ReadonlyArray<readonly [string, ReadonlyArray<Term.Literal>]> = [
  ...Array.map(Record.toEntries(samples), ([local, values]) => {
    const datatype = Term.namedNode(xsd.base + local);
    return [datatype.value, values.map((value) => new Term.Literal(value, datatype))] as const;
  }),
  [rdf.langString.value, [Term.literal('a', 'en')]],
  [rdf.dirLangString.value, [Term.literal('a', { language: 'en', direction: 'ltr' })]],
  [rdf.JSON.value, [new Term.Literal('null', rdf.JSON)]],
];

const witnessTable = MutableHashMap.fromIterable(witnessed);

/**
 * The datatypes with a value space here.
 *
 * @internal
 */
export const supported: ReadonlyArray<Term.NamedNode> = witnessed.map(([iri]) =>
  Term.namedNode(iri),
);

/**
 * Some values of a datatype (see `samples`); none for an unsupported one.
 *
 * @internal
 */
export const witnesses = (datatype: string): ReadonlyArray<Term.Literal> =>
  Option.getOrElse(MutableHashMap.get(witnessTable, datatype), () => []);

const isStringType = (datatype: string): boolean =>
  datatype === STRING ||
  [
    xsd.normalizedString.value,
    xsd.token.value,
    xsd.NMTOKEN.value,
    xsd.Name.value,
    xsd.NCName.value,
    xsd.language.value,
  ].some((iri) => iri === datatype);

/** The primitive datatype whose value space holds `datatype`'s. */
const spaceOf = (datatype: string): string => {
  if (Xsd.isIntegerDatatype(datatype)) return DECIMAL;
  if (isStringType(datatype)) return STRING;
  if (datatype === xsd.dateTimeStamp.value) return DATE_TIME;
  return datatype === xsd.yearMonthDuration.value || datatype === xsd.dayTimeDuration.value
    ? DURATION
    : datatype;
};

/** `text` without the zeros at its start; a pattern would backtrack on long runs of them. */
const trimLeadingZeros = (text: string): string => {
  let start = 0;
  while (text[start] === '0') start++;
  return text.slice(start);
};

const trimTrailingZeros = (text: string): string => {
  let end = text.length;
  while (text[end - 1] === '0') end--;
  return text.slice(0, end);
};

/** A decimal without sign `+`, redundant zeros or an empty fraction. */
const decimalText = (value: string): string => {
  const unsigned = value.startsWith('-') || value.startsWith('+') ? value.slice(1) : value;
  const [whole = '', fraction = ''] = unsigned.split('.');
  const integer = trimLeadingZeros(whole);
  const rest = trimTrailingZeros(fraction);
  const digits = `${integer === '' ? '0' : integer}${rest === '' ? '' : `.${rest}`}`;
  return value.startsWith('-') && digits !== '0' ? `-${digits}` : digits;
};

const DURATION_PARTS =
  /^-?P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(\.\d+)?S)?)?$/;

const durationText = (value: string): string => {
  const parts = DURATION_PARTS.exec(value) ?? [];
  const part = (index: number): bigint => BigInt(parts[index] ?? 0);
  const sign = value.startsWith('-') ? '-' : '';
  const months = part(1) * 12n + part(2);
  const seconds = ((part(3) * 24n + part(4)) * 60n + part(5)) * 60n + part(6);
  return `${decimalText(`${sign}${months}`)} ${decimalText(`${sign}${seconds}${parts[7] ?? ''}`)}`;
};

const pad = (count: number): string => String(count).padStart(2, '0');

/** The day after a date (which `T24:00:00` denotes the start of). */
const nextDay = (year: string, month: number, day: number): string => {
  const next = `${year}-${pad(month)}-${pad(day + 1)}`;
  if (Xsd.isValidLexical(xsd.date.value, next)) return next;
  if (month < 12) return `${year}-${pad(month + 1)}-01`;
  const following = BigInt(year) + 1n;
  const digits = String(following < 0n ? -following : following).padStart(4, '0');
  return `${following < 0n ? '-' : ''}${digits}-01-01`;
};

const TIMEZONE = /(?:Z|[+-]\d\d:\d\d)$/;

/** A date or time with one spelling of UTC, of midnight, of year zero and of a fraction. */
const dateTimeText = (value: string): string => {
  const zone = TIMEZONE.exec(value)?.[0] ?? '';
  const local = zone === '' ? value : value.slice(0, -zone.length);
  const [whole = '', fraction = ''] = local.split('.');
  const rest = trimTrailingZeros(fraction);
  const midnight = whole.endsWith('24:00:00');
  const [, year = '', month = '', day = ''] = midnight
    ? (/^(-?\d+)-(\d\d)-(\d\d)T/.exec(whole) ?? [])
    : [];
  const start = !midnight
    ? whole
    : year === ''
      ? '00:00:00'
      : `${nextDay(year, Number(month), Number(day))}T00:00:00`;
  const positive = /^-0000(?!\d)/.test(start) ? start.slice(1) : start;
  const utc = zone === '+00:00' || zone === '-00:00' ? 'Z' : zone;
  return `${positive}${rest === '' ? '' : `.${rest}`}${utc}`;
};

type JsonScalar = Exclude<Schema.Json, Schema.JsonArray | Schema.JsonObject>;

type JsonPart = { readonly text: string } | { readonly json: Schema.Json };

const jsonScalar = (json: JsonScalar): string =>
  Predicate.isString(json) ? Term.literal(json).key : Object.is(json, -0) ? '-0' : String(json);

const isJsonArray = (json: Schema.Json): json is Schema.JsonArray => Array.isArray(json);

const isScalar = (json: Schema.Json): json is JsonScalar =>
  json === null || !Predicate.isObjectOrArray(json);

/** A JSON value with its objects' members sorted. The stack is explicit: values nest deeply. */
const jsonText = (root: Schema.Json): string => {
  const out: Array<string> = [];
  const stack: Array<JsonPart> = [{ json: root }];
  for (;;) {
    const part = stack.pop();
    if (part === undefined) break;
    if ('text' in part) {
      out.push(part.text);
      continue;
    }
    const { json } = part;
    if (isScalar(json)) {
      out.push(jsonScalar(json));
    } else if (isJsonArray(json)) {
      out.push('[');
      stack.push({ text: ']' });
      for (let index = json.length - 1; index >= 0; index--) {
        stack.push({ text: ',' }, { json: json[index] ?? null });
      }
    } else {
      out.push('{');
      stack.push({ text: '}' });
      const members = Array.sort(
        Record.toEntries(json),
        Order.mapInput(Order.String, ([name]: readonly [string, Schema.Json]) => name),
      );
      members.forEach(([name, member]) => {
        stack.push({ text: ',' }, { json: member }, { text: `${jsonScalar(name)}:` });
      });
    }
  }
  return out.join('');
};

const textOf = Match.fn((space: string, _value: string) => space).pipe(
  Match.withReturnType<string>(),
  Match.when(DECIMAL, (_space, _s, value) => decimalText(value)),
  Match.when(xsd.boolean.value, (_space, _s, value) => String(value === 'true' || value === '1')),
  Match.when(
    Match.is(xsd.double.value, xsd.float.value),
    (space, _s, value) => Xsd.canonicalize(new Term.Literal(value, Term.namedNode(space))).value,
  ),
  Match.when(DURATION, (_space, _s, value) => durationText(value)),
  Match.when(xsd.hexBinary.value, (_space, _s, value) => value.toUpperCase()),
  Match.when(xsd.base64Binary.value, (_space, _s, value) => value.replaceAll(' ', '')),
  Match.when(
    Match.is(
      DATE_TIME,
      xsd.date.value,
      xsd.time.value,
      xsd.gYear.value,
      xsd.gYearMonth.value,
      xsd.gMonth.value,
      xsd.gMonthDay.value,
      xsd.gDay.value,
    ),
    (_space, _s, value) => dateTimeText(value),
  ),
  Match.orElse((_space, _s, value) => value),
);

/**
 * The value of a literal of a supported datatype; `None` if it is ill-typed.
 *
 * @internal
 */
export const valueOf = (literal: Term.Literal): Option.Option<Value> => {
  const datatype = literal.datatype.value;
  if (literal.language !== '') {
    const direction = Option.getOrElse(literal.direction, () => '');
    return Option.some({
      space: datatype,
      text: `${literal.language.toLowerCase()} ${direction} ${literal.value}`,
    });
  }
  if (datatype === rdf.JSON.value)
    return Option.map(Result.getSuccess(parse(literal.value)), (json) => ({
      space: datatype,
      text: jsonText(json),
    }));
  const space = spaceOf(datatype);
  if (!Xsd.isValidLexical(datatype, literal.value)) return Option.none();
  if (space === STRING && !isValidText(literal.value)) return Option.none();
  return Option.some({ space, text: textOf(space, literal.value) });
};

/**
 * Whether a value is in the value space of a supported datatype.
 *
 * @internal
 */
export const contains = (datatype: string, value: Value): boolean => {
  if (spaceOf(datatype) !== value.space) return false;
  if (datatype === value.space) return true;
  if (datatype === xsd.yearMonthDuration.value) return value.text.endsWith(' 0');
  if (datatype === xsd.dayTimeDuration.value) return value.text.startsWith('0 ');
  // For the other derived datatypes the text is a lexical form of the value.
  return Xsd.isValidLexical(datatype, value.text);
};

const overlaps = (from: string, into: string): boolean =>
  witnesses(from).some((literal) =>
    Option.exists(valueOf(literal), (value) => contains(into, value)),
  );

/**
 * Whether two supported datatypes have no value in common.
 *
 * @internal
 */
export const disjoint = (left: string, right: string): boolean =>
  !overlaps(left, right) && !overlaps(right, left);

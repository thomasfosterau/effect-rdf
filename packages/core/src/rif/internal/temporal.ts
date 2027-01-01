/**
 * Arithmetic on dates, times and durations, exact whatever the year or the
 * number of fractional digits.
 *
 * @internal
 */
import * as BigDecimal from 'effect/BigDecimal';
import * as Option from 'effect/Option';
import * as V from '../../sparql/internal/values.ts';
import * as Term from '../../Term.ts';
import { xsd } from '../../Vocab.ts';
import * as Xsd from '../../Xsd.ts';

/** @internal */
export type Kind = 'dateTime' | 'date' | 'time';

/**
 * A point in time as it is written: in its own timezone, if it has one.
 *
 * @internal
 */
export interface Moment {
  readonly kind: Kind;
  /** Days since 1970-01-01. A time is on a day of its own. */
  readonly day: bigint;
  /** Seconds since that day began. */
  readonly second: BigDecimal.BigDecimal;
  /** In minutes ahead of UTC. */
  readonly zone: Option.Option<number>;
}

/** @internal */
export interface Duration {
  readonly months: bigint;
  readonly seconds: BigDecimal.BigDecimal;
}

const DAY = BigDecimal.fromBigInt(86400n);
const ZERO = BigDecimal.fromBigInt(0n);

const floorDivide = (left: bigint, right: bigint): bigint => {
  const quotient = left / right;
  return left % right < 0n ? quotient - 1n : quotient;
};

/** The remainder of `floorDivide`, for a positive `right`. */
const modulo = (left: bigint, right: bigint): bigint => left - floorDivide(left, right) * right;

const floor = ({ value, scale }: BigDecimal.BigDecimal): bigint =>
  scale <= 0 ? value * 10n ** BigInt(-scale) : floorDivide(value, 10n ** BigInt(scale));

/** Counts days from a date of the Gregorian calendar, in which a year from March has its leap day last. */
const dayOf = (year: bigint, month: bigint, day: bigint): bigint => {
  const from = month > 2n ? year : year - 1n;
  const era = floorDivide(from, 400n);
  const yearOfEra = from - era * 400n;
  const dayOfYear = (153n * (month + (month > 2n ? -3n : 9n)) + 2n) / 5n + day - 1n;
  const dayOfEra = yearOfEra * 365n + yearOfEra / 4n - yearOfEra / 100n + dayOfYear;
  return era * 146097n + dayOfEra - 719468n;
};

/** @internal */
export const calendar = ({ day }: Moment) => {
  const shifted = day + 719468n;
  const era = floorDivide(shifted, 146097n);
  const dayOfEra = shifted - era * 146097n;
  const yearOfEra = (dayOfEra - dayOfEra / 1460n + dayOfEra / 36524n - dayOfEra / 146096n) / 365n;
  const dayOfYear = dayOfEra - (365n * yearOfEra + yearOfEra / 4n - yearOfEra / 100n);
  const shiftedMonth = (5n * dayOfYear + 2n) / 153n;
  const month = shiftedMonth + (shiftedMonth < 10n ? 3n : -9n);
  return {
    year: yearOfEra + era * 400n + (month <= 2n ? 1n : 0n),
    month,
    day: dayOfYear - (153n * shiftedMonth + 2n) / 5n + 1n,
  };
};

/** @internal */
export const clock = ({ second }: Moment) => {
  const whole = floor(second);
  return {
    hours: whole / 3600n,
    minutes: (whole / 60n) % 60n,
    seconds: BigDecimal.subtract(second, BigDecimal.fromBigInt(whole - (whole % 60n))),
  };
};

const MOMENT =
  /^(?:(-?\d+)-(\d\d)-(\d\d))?T?(?:(\d\d):(\d\d):(\d\d(?:\.\d+)?))?(Z|[+-]\d\d:\d\d)?$/;

const minutesOf = (zone: string): number =>
  zone === 'Z'
    ? 0
    : (zone.startsWith('-') ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4)));

/**
 * Reads a date or time from the text of its value.
 *
 * @internal
 */
export const readMoment = (kind: Kind, text: string): Moment => {
  const [, year, month, day, hours = '0', minutes = '0', seconds = '0', zone] =
    MOMENT.exec(text) ?? [];
  return {
    kind,
    day:
      year === undefined || month === undefined || day === undefined
        ? 0n
        : dayOf(BigInt(year), BigInt(month), BigInt(day)),
    second: BigDecimal.sum(
      BigDecimal.fromBigInt(BigInt(hours) * 3600n + BigInt(minutes) * 60n),
      BigDecimal.fromStringUnsafe(seconds),
    ),
    zone: Option.map(Option.fromUndefinedOr(zone), minutesOf),
  };
};

/**
 * Reads a duration from the text of its value: its months, a space and its
 * seconds.
 *
 * @internal
 */
export const readDuration = (text: string): Duration => {
  const [months = '0', seconds = '0'] = text.split(' ');
  return { months: BigInt(months), seconds: BigDecimal.fromStringUnsafe(seconds) };
};

const pad = (count: bigint, length = 2): string => String(count).padStart(length, '0');

const absolute = (count: bigint): bigint => (count < 0n ? -count : count);

const decimalText = (value: BigDecimal.BigDecimal): string =>
  Xsd.canonicalDecimal(value).replace(/\.0$/, '');

const secondsText = (seconds: BigDecimal.BigDecimal): string => {
  const text = decimalText(seconds);
  return /^\d(?:\.|$)/.test(text) ? `0${text}` : text;
};

const zoneText = (zone: number): string => {
  if (zone === 0) return 'Z';
  const minutes = BigInt(Math.abs(zone));
  return `${zone < 0 ? '-' : '+'}${pad(minutes / 60n)}:${pad(minutes % 60n)}`;
};

/** @internal */
export const momentLiteral = (moment: Moment): Term.Literal => {
  const { year, month, day } = calendar(moment);
  const { hours, minutes, seconds } = clock(moment);
  const date = `${year < 0n ? '-' : ''}${pad(absolute(year), 4)}-${pad(month)}-${pad(day)}`;
  const time = `${pad(hours)}:${pad(minutes)}:${secondsText(seconds)}`;
  const local = moment.kind === 'date' ? date : moment.kind === 'time' ? time : `${date}T${time}`;
  const zone = Option.match(moment.zone, { onNone: () => '', onSome: zoneText });
  return new Term.Literal(`${local}${zone}`, xsd[moment.kind]);
};

/** @internal */
export const monthsLiteral = (months: bigint): Term.Literal => {
  const size = absolute(months);
  const years = size / 12n === 0n ? '' : `${size / 12n}Y`;
  const rest = size % 12n === 0n && years !== '' ? '' : `${size % 12n}M`;
  return new Term.Literal(`${months < 0n ? '-' : ''}P${years}${rest}`, xsd.yearMonthDuration);
};

const part = (count: bigint | string, unit: string): string =>
  String(count) === '0' ? '' : `${count}${unit}`;

/** @internal */
export const secondsLiteral = (seconds: BigDecimal.BigDecimal): Term.Literal => {
  const size = BigDecimal.abs(seconds);
  const whole = floor(size);
  const rest = BigDecimal.subtract(size, BigDecimal.fromBigInt(whole - (whole % 60n)));
  const days = part(whole / 86400n, 'D');
  const time = [
    part((whole / 3600n) % 24n, 'H'),
    part((whole / 60n) % 60n, 'M'),
    part(decimalText(rest), 'S'),
  ].join('');
  const text = `${days}${time === '' ? '' : `T${time}`}`;
  return new Term.Literal(
    `${BigDecimal.isNegative(seconds) ? '-' : ''}P${text === '' ? 'T0S' : text}`,
    xsd.dayTimeDuration,
  );
};

/** When a moment is, in seconds; as if in UTC when it has no timezone. */
const instant = ({ day, second, zone }: Moment): BigDecimal.BigDecimal =>
  BigDecimal.sum(
    second,
    BigDecimal.fromBigInt(day * 86400n - BigInt(Option.getOrElse(zone, () => 0)) * 60n),
  );

const MOST_ZONE = BigDecimal.fromBigInt(14n * 3600n);

/**
 * The seconds between two moments. None when one has a timezone and the other
 * doesn't.
 *
 * @internal
 */
export const between = (left: Moment, right: Moment): Option.Option<BigDecimal.BigDecimal> =>
  Option.isSome(left.zone) === Option.isSome(right.zone)
    ? Option.some(BigDecimal.subtract(instant(left), instant(right)))
    : Option.none();

/**
 * Orders two moments. One without a timezone is ordered with one that has it
 * only if every timezone gives the same answer.
 *
 * @internal
 */
export const compare = (left: Moment, right: Moment): Option.Option<number> => {
  const difference = BigDecimal.subtract(instant(left), instant(right));
  const comparable =
    Option.isSome(left.zone) === Option.isSome(right.zone) ||
    BigDecimal.isGreaterThan(BigDecimal.abs(difference), MOST_ZONE);
  return comparable ? Option.some(BigDecimal.sign(difference)) : Option.none();
};

/** @internal */
export const addSeconds = (moment: Moment, seconds: BigDecimal.BigDecimal): Moment => {
  const total = BigDecimal.sum(moment.second, seconds);
  const days = floorDivide(floor(total), 86400n);
  return {
    ...moment,
    day: moment.kind === 'time' ? moment.day : moment.day + days,
    second:
      moment.kind === 'date'
        ? ZERO
        : BigDecimal.subtract(total, BigDecimal.multiply(BigDecimal.fromBigInt(days), DAY)),
  };
};

const daysInMonth = (year: bigint, month: bigint): bigint =>
  (month === 12n ? dayOf(year + 1n, 1n, 1n) : dayOf(year, month + 1n, 1n)) - dayOf(year, month, 1n);

/** @internal */
export const addMonths = (moment: Moment, months: bigint): Moment => {
  const date = calendar(moment);
  const total = date.year * 12n + date.month - 1n + months;
  const year = floorDivide(total, 12n);
  const month = modulo(total, 12n) + 1n;
  const last = daysInMonth(year, month);
  return { ...moment, day: dayOf(year, month, date.day < last ? date.day : last) };
};

/**
 * The number a numeric literal stands for; an evaluation error if it is
 * infinite or `NaN`.
 *
 * @internal
 */
export const exact = (num: V.Num): BigDecimal.BigDecimal =>
  num.kind === 0 || num.kind === 1
    ? V.toDecimal(num)
    : Number.isFinite(num.v)
      ? BigDecimal.fromNumberUnsafe(num.v)
      : V.fail('Not a finite number');

/**
 * To the nearest whole number, and up from halfway.
 *
 * @internal
 */
export const round = (value: BigDecimal.BigDecimal): bigint =>
  floor(BigDecimal.sum(value, BigDecimal.make(5n, 1)));

/** @internal */
export const divide = (
  left: BigDecimal.BigDecimal,
  right: BigDecimal.BigDecimal,
): BigDecimal.BigDecimal =>
  BigDecimal.isZero(right) ? V.fail('Division by zero') : V.divideDecimal(left, right);

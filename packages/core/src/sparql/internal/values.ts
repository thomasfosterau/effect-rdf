/**
 * Value-level helpers for expression evaluation: numeric type promotion and
 * arithmetic, comparisons, effective boolean value and the ORDER BY term
 * ordering.
 *
 * Errors are signalled by throwing `EvalFailure` (a cheap, stack-less
 * object); the public API converts them to `ExpressionError`s.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as BigDecimal from 'effect/BigDecimal';
import * as Equal from 'effect/Equal';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as String from 'effect/String';
import * as Term from '../../Term.ts';
import * as Xsd from '../../Xsd.ts';
import * as StringMap from './stringMap.ts';

export const XSD = 'http://www.w3.org/2001/XMLSchema#';
export const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

/** A thrown expression evaluation error. */
export class EvalFailure {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

/**
 * Runs `transform`, returning a thrown `EvalFailure` (an expression error) as the
 * failure; any other exception is a defect and propagates.
 */
export const catchEvalFailure = <A>(transform: () => A): Result.Result<A, EvalFailure> =>
  Result.try({
    try: transform,
    catch: (cause) => {
      if (cause instanceof EvalFailure) return cause;
      throw cause;
    },
  });

export const fail = (message: string): never => {
  throw new EvalFailure(message);
};

export const dt = {
  string: Term.namedNode(`${XSD}string`),
  boolean: Term.namedNode(`${XSD}boolean`),
  integer: Term.namedNode(`${XSD}integer`),
  decimal: Term.namedNode(`${XSD}decimal`),
  float: Term.namedNode(`${XSD}float`),
  double: Term.namedNode(`${XSD}double`),
  dateTime: Term.namedNode(`${XSD}dateTime`),
  dayTimeDuration: Term.namedNode(`${XSD}dayTimeDuration`),
  langString: Term.namedNode(`${RDF}langString`),
  dirLangString: Term.namedNode(`${RDF}dirLangString`),
} as const;

export const TRUE = new Term.Literal('true', dt.boolean);
export const FALSE = new Term.Literal('false', dt.boolean);
export const bool = (flag: boolean): Term.Literal => (flag ? TRUE : FALSE);

// -----------------------------------------------------------------------------
// Literal kinds
// -----------------------------------------------------------------------------

export const isLiteral = (term: Term.Term): term is Term.Literal => Term.isLiteral(term);

/** A simple literal or `xsd:string` (no language tag). */
export const isSimpleString = (term: Term.Term): term is Term.Literal =>
  Term.isLiteral(term) && term.language === '' && term.datatype.value === Term.XSD_STRING;

/** A string literal: simple, `xsd:string` or language-tagged. */
export const isStringLiteral = (term: Term.Term): term is Term.Literal =>
  Term.isLiteral(term) && (term.language !== '' || term.datatype.value === Term.XSD_STRING);

export const stringLike = (value: string, like: Term.Literal): Term.Literal =>
  like.language === ''
    ? new Term.Literal(value, dt.string)
    : Option.isNone(like.direction)
      ? new Term.Literal(value, dt.langString, like.language)
      : new Term.Literal(value, dt.dirLangString, like.language, like.direction.value);

export const simple = (value: string): Term.Literal => new Term.Literal(value, dt.string);

// -----------------------------------------------------------------------------
// Numerics
// -----------------------------------------------------------------------------

export type Num =
  | { readonly kind: 0; readonly v: bigint }
  | { readonly kind: 1; readonly v: BigDecimal.BigDecimal }
  | { readonly kind: 2; readonly v: number }
  | { readonly kind: 3; readonly v: number };

export const INTEGER = 0;
export const DECIMAL = 1;
export const FLOAT = 2;
export const DOUBLE = 3;

/** An `xsd:integer` of digits only, as nearly all are: nothing else needs checking. */
const SHORT_INTEGER = /^\d{1,15}$/;

export const isShortInteger = (term: Term.Literal): boolean =>
  term.datatype.value === dt.integer.value && SHORT_INTEGER.test(term.value);

/** The numeric value of each literal met, `None` for a non-numeric one. */
const numCache = new WeakMap<Term.Literal, Option.Option<Num>>();

const numOfValue = (value: Xsd.Value): Option.Option<Num> =>
  Predicate.isTagged(value, 'Integer')
    ? Option.some({ kind: 0, v: value.value })
    : Predicate.isTagged(value, 'Decimal')
      ? Option.some({ kind: 1, v: value.value })
      : Predicate.isTagged(value, 'Float')
        ? Option.some({ kind: 2, v: value.value })
        : Predicate.isTagged(value, 'Double')
          ? Option.some({ kind: 3, v: value.value })
          : Option.none();

/** The numeric value of a literal, `None` if it is not a valid numeric literal. */
export const numeric = (term: Term.Term): Option.Option<Num> => {
  if (!Term.isLiteral(term) || term.language !== '' || term.datatype.value === Term.XSD_STRING) {
    return Option.none();
  }
  // Quicker than looking in the cache
  if (isShortInteger(term)) {
    return Option.some({ kind: 0, v: BigInt(term.value) });
  }
  const value = term.datatype.value;
  const cached = numCache.get(term);
  if (cached !== undefined) return cached;
  const result =
    Xsd.isNumericDatatype(value) && Xsd.isValidLexical(value, term.value)
      ? numOfValue(Xsd.toValue(term))
      : Option.none();
  numCache.set(term, result);
  return result;
};

export const isNumeric = (term: Term.Term): boolean => Option.isSome(numeric(term));

export const toNumber = (num: Num): number =>
  num.kind === 0 ? Number(num.v) : num.kind === 1 ? BigDecimal.toNumberUnsafe(num.v) : num.v;

export const toDecimal = (num: Num): BigDecimal.BigDecimal =>
  num.kind === 0 ? BigDecimal.fromBigInt(num.v) : num.kind === 1 ? num.v : fail('Not a decimal');

/** Promotes a numeric value to (at least) the given kind. */
export const promote = (num: Num, kind: number): Num => {
  if (num.kind >= kind) return num;
  return kind === DECIMAL
    ? { kind: 1, v: toDecimal(num) }
    : kind === FLOAT
      ? { kind: 2, v: Math.fround(toNumber(num)) }
      : { kind: 3, v: toNumber(num) };
};

export const numLiteral = (num: Num): Term.Literal =>
  num.kind === 0
    ? new Term.Literal(num.v.toString(), dt.integer)
    : num.kind === 1
      ? new Term.Literal(Xsd.canonicalDecimal(num.v), dt.decimal)
      : num.kind === 2
        ? new Term.Literal(Xsd.canonicalFloat(num.v), dt.float)
        : new Term.Literal(Xsd.canonicalDouble(num.v), dt.double);

/** The numeric value of a literal; an evaluation error if it has none. */
export const requireNum = (term: Term.Term): Num => {
  const option = numeric(term);
  return Option.isSome(option) ? option.value : fail('Expected a numeric literal');
};

const DIVISION_SCALE = 18;

/** `op` on two values already promoted to the common `kind`. */
const arithmeticAt = (kind: number, op: '+' | '-' | '*' | '/', px: Num, py: Num): Num => {
  if (px.kind === 0 && py.kind === 0) {
    const pxV = px.v;
    const pyV = py.v;
    return { kind: 0, v: op === '+' ? pxV + pyV : op === '-' ? pxV - pyV : pxV * pyV };
  }
  if (px.kind === 1 && py.kind === 1) {
    const pxV = px.v;
    const pyV = py.v;
    if (op === '/') {
      if (BigDecimal.isZero(pyV)) return fail('Division by zero');
      return { kind: 1, v: divideDecimal(pxV, pyV) };
    }
    return {
      kind: 1,
      v:
        op === '+'
          ? BigDecimal.sum(pxV, pyV)
          : op === '-'
            ? BigDecimal.subtract(pxV, pyV)
            : BigDecimal.multiply(pxV, pyV),
    };
  }
  // The remaining kinds (float, double) carry a JS `number`.
  const firstNumber = toNumber(px);
  const secondNumber = toNumber(py);
  const sum =
    op === '+'
      ? firstNumber + secondNumber
      : op === '-'
        ? firstNumber - secondNumber
        : op === '*'
          ? firstNumber * secondNumber
          : firstNumber / secondNumber;
  return kind === FLOAT ? { kind: 2, v: Math.fround(sum) } : { kind: 3, v: sum };
};

const compute = (op: '+' | '-' | '*' | '/', first: Num, second: Num): Num => {
  const common = Math.max(first.kind, second.kind);
  const kind = op === '/' && common === INTEGER ? DECIMAL : common;
  return arithmeticAt(kind, op, promote(first, kind), promote(second, kind));
};

export const arithmetic = (
  op: '+' | '-' | '*' | '/',
  firstTerm: Term.Term,
  secondTerm: Term.Term,
): Term.Literal => numLiteral(compute(op, requireNum(firstTerm), requireNum(secondTerm)));

/** The most digits of a number that is added up as a JavaScript number, and the most those reach. */
const SHORT_DIGITS = 15;
const SHORT_LIMIT = 10 ** SHORT_DIGITS;

/**
 * Adds up integers and decimals exactly. Short ones, as nearly all are, are read from their digits
 * into one safe integer for each number of decimal places, without an object for each.
 */
class ExactSum {
  /** The sums of the digits of short numbers, by their decimal places. */
  private readonly short: globalThis.Array<number> = [];
  /** The sum of the others. */
  private long: Num = { kind: INTEGER, v: 0n };
  private hasDecimal = false;
  /** The datatype of the last short number: literals mostly share the object. */
  private datatype: Term.NamedNode = dt.integer;
  private isDecimal = false;

  /** Adds a literal, unless it is a float or a double. An evaluation error if it is no number. */
  add(term: Term.Term): boolean {
    if (Term.isLiteral(term) && this.isExact(term.datatype) && this.addShort(term.value)) {
      return true;
    }
    const num = requireNum(term);
    if (num.kind > DECIMAL) return false;
    this.long = compute('+', this.long, num);
    return true;
  }

  get total(): Num {
    const all = this.short.reduce<Num>(
      (before, digits, scale) => compute('+', before, withPlaces(digits, scale)),
      this.long,
    );
    return this.hasDecimal ? promote(all, DECIMAL) : all;
  }

  /** Whether the datatype is `xsd:integer` or `xsd:decimal`. */
  private isExact(datatype: Term.NamedNode): boolean {
    if (datatype === this.datatype) return true;
    const isDecimal = datatype.value === dt.decimal.value;
    if (!isDecimal && datatype.value !== dt.integer.value) return false;
    this.datatype = datatype;
    this.isDecimal = isDecimal;
    return true;
  }

  /** Adds digits with at most a minus sign and, in a decimal, a point between them. */
  private addShort(text: string): boolean {
    if (text.length > SHORT_DIGITS || !PLAIN_DECIMAL.test(text)) return false;
    const point = text.indexOf('.');
    if (point >= 0 && !this.isDecimal) return false;
    const scale = point < 0 ? 0 : text.length - 1 - point;
    // Exact: with so few digits, what reading and scaling round off is under a quarter
    const digits = Math.round(Number(text) * 10 ** scale);
    const reached = (this.short[scale] ?? 0) + digits;
    this.hasDecimal ||= this.isDecimal;
    // The next number could take it past the safe integers
    if (Math.abs(reached) > Number.MAX_SAFE_INTEGER - SHORT_LIMIT) {
      this.long = compute('+', this.long, withPlaces(reached, scale));
      this.short[scale] = 0;
    } else this.short[scale] = reached;
    return true;
  }
}

/** Digits with at most a minus sign and a point between them. */
const PLAIN_DECIMAL = /^-?\d+(?:\.\d+)?$/;

/** `digits` with the last `scale` of them after the point. */
const withPlaces = (digits: number, scale: number): Num =>
  scale === 0
    ? { kind: INTEGER, v: BigInt(digits) }
    : { kind: DECIMAL, v: BigDecimal.make(BigInt(digits), scale) };

/** A plain `xsd:double`, whose text JavaScript reads the same way. */
const PLAIN_DOUBLE = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** `requireNum`, quicker for a plain `xsd:double`: reading one again beats looking in the cache. */
const requireDouble = (term: Term.Term): Num =>
  Term.isLiteral(term) && term.datatype.value === dt.double.value && PLAIN_DOUBLE.test(term.value)
    ? { kind: DOUBLE, v: Number(term.value) }
    : requireNum(term);

const addUp = (terms: ReadonlyArray<Term.Term>): Num => {
  const exact = new ExactSum();
  const end = terms.findIndex((term) => !exact.add(term));
  // From the first float or double on, each addition rounds, so their order counts
  return end < 0
    ? exact.total
    : terms
        .slice(end)
        .reduce<Num>((total, term) => compute('+', total, requireDouble(term)), exact.total);
};

/** The sum of numeric literals, `0` of none. */
export const sum = (terms: ReadonlyArray<Term.Term>): Term.Literal => numLiteral(addUp(terms));

/** The mean of numeric literals, `0` of none. */
export const mean = (terms: ReadonlyArray<Term.Term>): Term.Literal =>
  Array.isReadonlyArrayEmpty(terms)
    ? numLiteral({ kind: INTEGER, v: 0n })
    : numLiteral(compute('/', addUp(terms), { kind: INTEGER, v: BigInt(terms.length) }));

/** Decimal division with a fixed number of fractional digits (rounded half-even). */
export const divideDecimal = (
  left: BigDecimal.BigDecimal,
  right: BigDecimal.BigDecimal,
): BigDecimal.BigDecimal => {
  const exact = BigDecimal.divide(left, right);
  const scaled = BigDecimal.round(
    Option.getOrElse(exact, () => BigDecimal.fromBigInt(0n)),
    {
      scale: DIVISION_SCALE,
      mode: 'half-even',
    },
  );
  return BigDecimal.normalize(scaled);
};

export const negate = (term: Term.Term): Term.Literal => {
  return negateNum(requireNum(term));
};

const negateNum = (num: Num): Term.Literal =>
  numLiteral(
    num.kind === 0
      ? { kind: 0, v: -num.v }
      : num.kind === 1
        ? { kind: 1, v: BigDecimal.negate(num.v) }
        : num.kind === 2
          ? { kind: 2, v: -num.v }
          : { kind: 3, v: -num.v },
  );

/** Compares two numerics; returns NaN when unordered (NaN operands). */
export const compareNum = (left: Num, right: Num): number => {
  const kind = Math.max(left.kind, right.kind);
  if (kind <= DECIMAL) {
    if (left.kind === 0 && right.kind === 0) {
      const unit = left.v;
      const value = right.v;
      return unit < value ? -1 : unit > value ? 1 : 0;
    }
    const firstDecimal = toDecimal(left);
    const secondDecimal = toDecimal(right);
    return BigDecimal.isLessThan(firstDecimal, secondDecimal)
      ? -1
      : BigDecimal.isGreaterThan(firstDecimal, secondDecimal)
        ? 1
        : 0;
  }
  const firstNumber = toNumber(promote(left, kind));
  const secondNumber = toNumber(promote(right, kind));
  if (Number.isNaN(firstNumber) || Number.isNaN(secondNumber)) return NaN;
  return firstNumber < secondNumber ? -1 : firstNumber > secondNumber ? 1 : 0;
};

// -----------------------------------------------------------------------------
// Date/time and durations
// -----------------------------------------------------------------------------

const DATE_KINDS: ReadonlyMap<string, true> = StringMap.setOf([
  'dateTime',
  'dateTimeStamp',
  'date',
  'time',
  'gYear',
  'gYearMonth',
  'gMonth',
  'gMonthDay',
  'gDay',
]);

interface DateValue {
  readonly kind: string;
  readonly millis: number;
  /** Whether the value has a timezone. */
  readonly zoned: boolean;
}

/** The date/time value of each literal met, `None` for any other. */
const dateCache = new WeakMap<Term.Literal, Option.Option<DateValue>>();

const computeDateValue = (literal: Term.Literal): Option.Option<DateValue> => {
  if (!literal.datatype.value.startsWith(XSD)) return Option.none();
  const local = literal.datatype.value.slice(XSD.length);
  if (!DATE_KINDS.has(local)) return Option.none();
  // `toValue` validates: an ill-formed literal maps to `Other`.
  const value = Xsd.toValue(literal);
  if (!Predicate.isTagged(value, 'DateTime')) return Option.none();
  return Option.some({
    kind: local === 'dateTimeStamp' ? 'dateTime' : local,
    millis: value.epochMillis,
    zoned: Option.isSome(value.timezone),
  });
};

export const dateValue = (term: Term.Term): Option.Option<DateValue> => {
  if (!Term.isLiteral(term)) return Option.none();
  const cached = dateCache.get(term);
  if (cached !== undefined) return cached;
  const result = computeDateValue(term);
  dateCache.set(term, result);
  return result;
};

const FOURTEEN_HOURS = 14 * 3600 * 1000;

const BEFORE = Option.some(-1);
const SAME = Option.some(0);
const AFTER = Option.some(1);

/** Compares two date/time values of the same kind; `None` if indeterminate. */
export const compareDates = (left: DateValue, right: DateValue): Option.Option<number> => {
  if (left.kind !== right.kind) return Option.none();
  if (left.zoned !== right.zoned) {
    const diff = left.millis - right.millis;
    if (Math.abs(diff) <= FOURTEEN_HOURS) return Option.none();
    return diff < 0 ? BEFORE : AFTER;
  }
  return left.millis < right.millis ? BEFORE : left.millis > right.millis ? AFTER : SAME;
};

interface DurationValue {
  readonly kind: string;
  readonly months: number;
  readonly seconds: number;
}

/** The duration value of each literal met, `None` for any other. */
const durationCache = new WeakMap<Term.Literal, Option.Option<DurationValue>>();

const computeDurationValue = (literal: Term.Literal): Option.Option<DurationValue> => {
  const firstValue = literal.datatype.value;
  if (
    firstValue !== `${XSD}duration` &&
    firstValue !== `${XSD}dayTimeDuration` &&
    firstValue !== `${XSD}yearMonthDuration`
  ) {
    return Option.none();
  }
  const secondValue = Xsd.toValue(literal);
  return Predicate.isTagged(secondValue, 'Duration')
    ? Option.some({
        kind: firstValue.slice(XSD.length),
        months: secondValue.months,
        seconds: secondValue.seconds,
      })
    : Option.none();
};

export const durationValue = (term: Term.Term): Option.Option<DurationValue> => {
  if (!Term.isLiteral(term)) return Option.none();
  const cached = durationCache.get(term);
  if (cached !== undefined) return cached;
  const result = computeDurationValue(term);
  durationCache.set(term, result);
  return result;
};

// -----------------------------------------------------------------------------
// Strings
// -----------------------------------------------------------------------------

const SURROGATE = /[\uD800-\uDFFF]/;

/** Compares strings by Unicode code points. */
export const compareCodepoints = (left: string, right: string): number =>
  left === right
    ? 0
    : // Without surrogates, UTF-16 order is code point order.
      !SURROGATE.test(left) && !SURROGATE.test(right)
      ? left < right
        ? -1
        : 1
      : compareWithSurrogates(left, right);

const compareWithSurrogates = (left: string, right: string): number => {
  const smallest = Math.min(left.length, right.length);
  // The first offset where the strings differ (`n` if one is a prefix of the other).
  let index = 0;
  while (index < smallest && left.charCodeAt(index) === right.charCodeAt(index)) {
    index++;
  }
  if (index < smallest) {
    const code = left.charCodeAt(index);
    const yValue = right.charCodeAt(index);
    const xs = code >= 0xd800 && code <= 0xdfff;
    const ys = yValue >= 0xd800 && yValue <= 0xdfff;
    if (xs !== ys) return xs ? 1 : -1;
    return code < yValue ? -1 : 1;
  }
  return left.length < right.length ? -1 : left.length > right.length ? 1 : 0;
};

// -----------------------------------------------------------------------------
// Equality and ordering
// -----------------------------------------------------------------------------

const isBooleanLiteral = (term: Term.Term): term is Term.Literal =>
  Term.isLiteral(term) &&
  term.datatype.value === `${XSD}boolean` &&
  Xsd.isValidLexical(term.datatype.value, term.value);

const booleanValue = (literal: Term.Literal): boolean =>
  literal.value === 'true' || literal.value === '1';

/**
 * Compares two literals by value (for `<`, `>`, …). Returns a number (NaN for
 * unordered) or throws if they are not comparable.
 */
export const compareLiterals = (left: Term.Term, right: Term.Term): number => {
  const firstOption = numeric(left);
  const secondOption = numeric(right);
  if (Option.isSome(firstOption) && Option.isSome(secondOption))
    return compareNum(firstOption.value, secondOption.value);
  if (isSimpleString(left) && isSimpleString(right))
    return compareCodepoints(left.value, right.value);
  if (
    Term.isLiteral(left) &&
    Term.isLiteral(right) &&
    left.language !== '' &&
    left.language === right.language &&
    Equal.equals(left.direction, right.direction)
  ) {
    return compareCodepoints(left.value, right.value);
  }
  if (isBooleanLiteral(left) && isBooleanLiteral(right)) {
    return Number(booleanValue(left)) - Number(booleanValue(right));
  }
  const da = dateValue(left);
  const db = dateValue(right);
  if (Option.isSome(da) && Option.isSome(db)) {
    const option = compareDates(da.value, db.value);
    if (Option.isSome(option)) return option.value;
    return fail('Indeterminate date comparison');
  }
  const ua = durationValue(left);
  const ub = durationValue(right);
  if (Option.isSome(ua) && Option.isSome(ub)) {
    const firstValue = ua.value;
    const secondValue = ub.value;
    if (firstValue.months === secondValue.months)
      return Math.sign(firstValue.seconds - secondValue.seconds);
    if (firstValue.seconds === secondValue.seconds)
      return Math.sign(firstValue.months - secondValue.months);
    return fail('Indeterminate duration comparison');
  }
  return fail('Incomparable values');
};

/** `compareLiterals`, quicker for two `xsd:integer`s, as in most filters. */
export const compareOperands = (left: Term.Literal, right: Term.Literal): number =>
  isShortInteger(left) && isShortInteger(right)
    ? Math.sign(Number(left.value) - Number(right.value))
    : compareLiterals(left, right);

const isKnownLiteral = (literal: Term.Literal): boolean =>
  literal.language !== '' || Xsd.isKnownDatatype(literal.datatype.value);

/** RDF term equality with value semantics (`=`). Throws on type errors. */
export const equals = (left: Term.Term, right: Term.Term): boolean => {
  const ta = Term.isTriple(left);
  const tb = Term.isTriple(right);
  if (ta || tb) {
    if (!ta || !tb) return false;
    return (
      equals(left.subject, right.subject) &&
      equals(left.predicate, right.predicate) &&
      equals(left.object, right.object)
    );
  }
  if (!Term.isLiteral(left) || !Term.isLiteral(right)) return left.key === right.key;
  if (isSimpleString(left) && isSimpleString(right)) return left.value === right.value;
  const firstOption = numeric(left);
  const secondOption = numeric(right);
  if (Option.isSome(firstOption) && Option.isSome(secondOption))
    return compareNum(firstOption.value, secondOption.value) === 0;
  if (left.key === right.key) return true;
  if (isBooleanLiteral(left) && isBooleanLiteral(right))
    return booleanValue(left) === booleanValue(right);
  const da = dateValue(left);
  const db = dateValue(right);
  if (Option.isSome(da) && Option.isSome(db)) {
    if (da.value.kind !== db.value.kind) return false;
    const option = compareDates(da.value, db.value);
    if (Option.isNone(option)) return fail('Indeterminate date comparison');
    return option.value === 0;
  }
  const ua = durationValue(left);
  const ub = durationValue(right);
  if (Option.isSome(ua) && Option.isSome(ub)) {
    return ua.value.months === ub.value.months && ua.value.seconds === ub.value.seconds;
  }
  if (left.language !== '' || right.language !== '') {
    // Language-tagged strings are equal only when they are the same term.
    return false;
  }
  // Both literals with known, value-disjoint datatypes are unequal; anything
  // else (unknown datatypes, ill-formed values) is a type error.
  if (
    isKnownLiteral(left) &&
    isKnownLiteral(right) &&
    Xsd.isWellFormed(left) &&
    Xsd.isWellFormed(right) &&
    left.datatype.value !== right.datatype.value
  ) {
    return false;
  }
  return fail('Cannot compare literals');
};

/** Effective boolean value. */
const numEbv = (num: Num): boolean =>
  num.kind === 0
    ? num.v !== 0n
    : num.kind === 1
      ? !BigDecimal.isZero(num.v)
      : !(num.v === 0 || Number.isNaN(num.v));

export const ebv = (term: Term.Term): boolean => {
  // What comparisons return
  if (term === TRUE) return true;
  if (term === FALSE) return false;
  if (!Term.isLiteral(term)) return fail('EBV of a non-literal');
  const value = term.datatype.value;
  if (value === `${XSD}boolean`) {
    if (!Xsd.isValidLexical(value, term.value)) return fail('Invalid boolean');
    return booleanValue(term);
  }
  // SPARQL 1.2 narrows 1.1's rules: an ill-formed boolean and a
  // language-tagged string are type errors (sparql12/expression/not-not).
  if (term.language === '' && value === Term.XSD_STRING) return String.isNonEmpty(term.value);
  if (Xsd.isNumericDatatype(value)) {
    const option = numeric(term);
    return Option.isSome(option) && numEbv(option.value);
  }
  return fail('EBV is not defined for this literal');
};

/** The `ORDER BY` rank of a bound term: blank nodes < IRIs < literals < triple terms. */
const termRank = (term: Term.Term): number =>
  Term.isBlankNode(term)
    ? 1
    : Term.isNamedNode(term)
      ? 2
      : Term.isLiteral(term)
        ? 3
        : Term.isTriple(term)
          ? 4
          : 5;

/** Orders two literals syntactically: by datatype, then language, then lexical form. */
const compareLiteralSyntax = (firstLiteral: Term.Literal, secondLiteral: Term.Literal): number =>
  compareCodepoints(firstLiteral.datatype.value, secondLiteral.datatype.value) ||
  compareCodepoints(firstLiteral.language, secondLiteral.language) ||
  compareCodepoints(
    Option.getOrElse(firstLiteral.direction, () => ''),
    Option.getOrElse(secondLiteral.direction, () => ''),
  ) ||
  compareCodepoints(firstLiteral.value, secondLiteral.value);

const isNaNum = (num: Num): boolean => num.kind >= FLOAT && Number.isNaN(num.v);

/**
 * The value class a literal sorts in: simple strings, then language-tagged
 * strings, then well-formed numerics (all numeric datatypes together, so they
 * stay ordered by value), then every other literal.
 */
const literalClass = (literal: Term.Literal): number =>
  literal.language !== ''
    ? 1
    : literal.datatype.value === Term.XSD_STRING
      ? 0
      : Option.isSome(numeric(literal))
        ? 2
        : 3;

/**
 * Orders two literals, consistently with a total order: by value class,
 * then by value where the class has one, then syntactically. Outside the
 * numerics, literals of different datatypes order by datatype IRI, so a
 * cross-datatype value comparison never makes the order cyclic.
 */
const compareLiteralOrder = (firstLiteral: Term.Literal, secondLiteral: Term.Literal): number => {
  if (isShortInteger(firstLiteral) && isShortInteger(secondLiteral)) {
    return (
      Number(firstLiteral.value) - Number(secondLiteral.value) ||
      compareLiteralSyntax(firstLiteral, secondLiteral)
    );
  }
  const ka = literalClass(firstLiteral);
  const kb = literalClass(secondLiteral);
  if (ka !== kb) return ka - kb;
  const firstOption = numeric(firstLiteral);
  const secondOption = numeric(secondLiteral);
  if (Option.isSome(firstOption) && Option.isSome(secondOption)) {
    // NaN sorts before every other number.
    const nx = isNaNum(firstOption.value);
    const ny = isNaNum(secondOption.value);
    if (nx !== ny) return nx ? -1 : 1;
    const compareNumValue = nx ? 0 : compareNum(firstOption.value, secondOption.value);
    return compareNumValue !== 0
      ? compareNumValue
      : compareLiteralSyntax(firstLiteral, secondLiteral);
  }
  if (ka === 3 && firstLiteral.datatype.value !== secondLiteral.datatype.value)
    return compareLiteralSyntax(firstLiteral, secondLiteral);
  const compared = Result.try(() => compareLiterals(firstLiteral, secondLiteral));
  if (Result.isSuccess(compared)) {
    const success = compared.success;
    if (!Number.isNaN(success) && success !== 0) return success;
  }
  return compareLiteralSyntax(firstLiteral, secondLiteral);
};

/**
 * The total ordering used by `ORDER BY` on bound terms: blank nodes < IRIs <
 * literals < triple terms; literals are ordered by value where comparable
 * and otherwise by datatype, language and lexical form.
 */
export const compareTerms = (left: Term.Term, right: Term.Term): number => {
  const ra = termRank(left);
  const rb = termRank(right);
  if (ra !== rb) return ra - rb;
  if (Term.isLiteral(left) && Term.isLiteral(right)) return compareLiteralOrder(left, right);
  if (Term.isTriple(left) && Term.isTriple(right)) {
    return (
      compareTerms(left.subject, right.subject) ||
      compareTerms(left.predicate, right.predicate) ||
      compareTerms(left.object, right.object)
    );
  }
  if (
    (Term.isBlankNode(left) || Term.isNamedNode(left)) &&
    (Term.isBlankNode(right) || Term.isNamedNode(right))
  ) {
    return compareCodepoints(left.value, right.value);
  }
  return 0;
};

/** `compareTerms` on possibly unbound terms (`None`), with unbound first. */
export const orderCompare = (
  left: Option.Option<Term.Term>,
  right: Option.Option<Term.Term>,
): number =>
  Option.isNone(left)
    ? Option.isNone(right)
      ? 0
      : -1
    : Option.isNone(right)
      ? 1
      : compareTerms(left.value, right.value);

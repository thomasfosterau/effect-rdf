/**
 * Ordering of RDF terms following the SPARQL `<` operator, as required by the
 * SHACL value range and property pair constraint components.
 *
 * @internal
 */
import { Term, Xsd } from '../../index.ts';
import * as BigDecimal from 'effect/BigDecimal';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';

type Sign = -1 | 0 | 1;

type Num =
  | { readonly kind: 'integer'; readonly value: bigint }
  | { readonly kind: 'decimal'; readonly value: BigDecimal.BigDecimal }
  | { readonly kind: 'float'; readonly value: number };

// Built once: `toNum` runs for every numeric comparison.
const toNum: (v: Xsd.Value) => Option.Option<Num> = Match.type<Xsd.Value>().pipe(
  Match.tag('Integer', (integer) => Option.some<Num>({ kind: 'integer', value: integer.value })),
  Match.tag('Decimal', (decimal) => Option.some<Num>({ kind: 'decimal', value: decimal.value })),
  Match.tag('Float', 'Double', (value) => Option.some<Num>({ kind: 'float', value: value.value })),
  Match.orElse(() => Option.none<Num>()),
);

const sign = (count: number): Sign => (count < 0 ? -1 : count > 0 ? 1 : 0);

const toFloat = (num: Num): number =>
  num.kind === 'float'
    ? num.value
    : Number(num.kind === 'integer' ? num.value : BigDecimal.format(num.value));

const toDecimal = (node: Exclude<Num, { readonly kind: 'float' }>): BigDecimal.BigDecimal =>
  node.kind === 'integer' ? BigDecimal.fromBigInt(node.value) : node.value;

const compareNum = (left: Num, right: Num): Option.Option<Sign> => {
  if (left.kind === 'float' || right.kind === 'float') {
    const float = toFloat(left);
    const yValue = toFloat(right);
    if (Number.isNaN(float) || Number.isNaN(yValue)) return Option.none();
    return Option.some(sign(float - yValue) || (float < yValue ? -1 : float > yValue ? 1 : 0));
  }
  if (left.kind === 'integer' && right.kind === 'integer')
    return Option.some(left.value < right.value ? -1 : left.value > right.value ? 1 : 0);
  return Option.some(BigDecimal.Order(toDecimal(left), toDecimal(right)));
};

const FOURTEEN_HOURS = 14 * 60 * 60 * 1000;

const order = <A>(left: A, right: A): Sign => (left < right ? -1 : left > right ? 1 : 0);

const isString = Predicate.isTagged('String');
const isBoolean = Predicate.isTagged('Boolean');
const isDateTime = Predicate.isTagged('DateTime');
const isDuration = Predicate.isTagged('Duration');
const isOther = Predicate.isTagged('Other');

/** Simple literals / xsd:string are ordered; language-tagged strings only when they share a tag. */
const stringsComparable = (left: Term.Literal, right: Term.Literal): boolean =>
  left.language !== '' || right.language !== ''
    ? left.language.toLowerCase() === right.language.toLowerCase()
    : left.datatype.value === XSD_STRING && right.datatype.value === XSD_STRING;

const none = Option.none<Sign>();

const compareDateTimes = (
  left: Extract<Xsd.Value, { readonly _tag: 'DateTime' }>,
  right: Extract<Xsd.Value, { readonly _tag: 'DateTime' }>,
): Option.Option<Sign> => {
  if (left.kind !== right.kind) return none;
  const difference = left.epochMillis - right.epochMillis;
  // One value has a timezone and the other does not: the result is only
  // determinate when they are more than 14 hours apart.
  return Option.isSome(left.timezone) === Option.isSome(right.timezone) ||
    Math.abs(difference) > FOURTEEN_HOURS
    ? Option.some(sign(difference))
    : none;
};

const compareDurations = (
  left: Extract<Xsd.Value, { readonly _tag: 'Duration' }>,
  right: Extract<Xsd.Value, { readonly _tag: 'Duration' }>,
): Option.Option<Sign> => {
  const firstSign = sign(left.months - right.months);
  const secondSign = sign(left.seconds - right.seconds);
  if (firstSign === 0) return Option.some(secondSign);
  return secondSign === 0 || secondSign === firstSign ? Option.some(firstSign) : none;
};

// Plain guards rather than a `Match`: this runs for every value of every
// range and property pair constraint. The right value must be of the same kind.
const compareValues = (
  va: Xsd.Value,
  vb: Xsd.Value,
  firstLiteral: Term.Literal,
  secondLiteral: Term.Literal,
): Option.Option<Sign> => {
  if (isString(va))
    return isString(vb) && stringsComparable(firstLiteral, secondLiteral)
      ? Option.some(order(va.value, vb.value))
      : none;
  if (isBoolean(va))
    return isBoolean(vb) ? Option.some(va.value === vb.value ? 0 : va.value ? 1 : -1) : none;
  if (isDateTime(va)) return isDateTime(vb) ? compareDateTimes(va, vb) : none;
  if (isDuration(va)) return isDuration(vb) ? compareDurations(va, vb) : none;
  return isOther(va) && isOther(vb) && firstLiteral.key === secondLiteral.key
    ? Option.some(0)
    : none;
};

const compareLiterals = (left: Term.Literal, right: Term.Literal): Option.Option<Sign> => {
  const va = Xsd.toValue(left);
  const vb = Xsd.toValue(right);
  const na = toNum(va);
  const nb = toNum(vb);
  if (Option.isSome(na) && Option.isSome(nb)) return compareNum(na.value, nb.value);
  if (Option.isSome(na) || Option.isSome(nb)) return Option.none();
  return compareValues(va, vb, left, right);
};

/**
 * Compares two terms. Returns `None` when they are not comparable (in which
 * case every SPARQL comparison yields an error, i.e. false).
 *
 * @internal
 */
export const compareTerms = (left: Term.Term, right: Term.Term): Option.Option<Sign> =>
  Term.isLiteral(left) && Term.isLiteral(right) ? compareLiterals(left, right) : Option.none();

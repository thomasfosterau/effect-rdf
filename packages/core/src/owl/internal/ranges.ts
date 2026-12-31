/**
 * Which values a set of data ranges has in common: all of them when there are
 * few, for the reasoner to count and tell apart.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Datatypes from '../../internal/datatypes.ts';
import * as Term from '../../Term.ts';
import { owl, rdf, rdfs, xsd } from '../../Vocab.ts';
import * as Strings from './strings.ts';

/**
 * A literal's value. Two literals have the same value when their `key` is equal.
 *
 * @internal
 */
export interface Value {
  readonly key: string;
  readonly space: string;
  readonly text: string;
  readonly literal: Term.Literal;
}

/**
 * @internal
 */
export interface FacetValue {
  /** The facet's local name. */
  readonly name: string;
  readonly value: Value;
}

/**
 * A data range that is not built from others.
 *
 * @internal
 */
export type Atom =
  | { readonly _tag: 'OneOf'; readonly values: ReadonlyMap<string, Value> }
  | {
      readonly _tag: 'Type';
      readonly datatype: string;
      readonly facets: ReadonlyArray<FacetValue>;
    };

type TypeAtom = Extract<Atom, { readonly _tag: 'Type' }>;

const DECIMAL = xsd.decimal.value;
const STRING = xsd.string.value;
const DATE_TIME = xsd.dateTime.value;
const RATIONAL = owl.rational.value;

const supported: ReadonlySet<string> = new Set(
  Datatypes.supported.map((datatype) => datatype.value),
);

// -----------------------------------------------------------------------------
// Rational numbers
// -----------------------------------------------------------------------------

/** `numerator / denominator` in lowest terms, with `denominator` positive; `denominator` 0 is an infinity. */
interface Rational {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

const gcd = (left: bigint, right: bigint): bigint => {
  let [divisor, rest] = [left < 0n ? -left : left, right];
  while (rest !== 0n) [divisor, rest] = [rest, divisor % rest];
  return divisor;
};

const rational = (numerator: bigint, denominator: bigint): Rational => {
  const common = gcd(numerator, denominator);
  return common > 1n
    ? { numerator: numerator / common, denominator: denominator / common }
    : { numerator, denominator };
};

const integer = (numerator: bigint): Rational => ({ numerator, denominator: 1n });

const NEGATIVE_INFINITY: Rational = { numerator: -1n, denominator: 0n };
const POSITIVE_INFINITY: Rational = { numerator: 1n, denominator: 0n };

const compare = (left: Rational, right: Rational): number => {
  if (left.denominator === 0n || right.denominator === 0n) {
    const [first, second] = [left, right].map((value) =>
      value.denominator === 0n ? Number(value.numerator) : 0,
    );
    return (first ?? 0) - (second ?? 0);
  }
  const difference = left.numerator * right.denominator - right.numerator * left.denominator;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
};

const ofDecimal = (text: string): Rational => {
  const [whole = '0', fraction = ''] = text.split('.');
  return rational(BigInt(`${whole}${fraction}`), 10n ** BigInt(fraction.length));
};

const ofRational = (text: string): Rational => {
  const [numerator = '0', denominator = '1'] = text.split('/');
  return rational(BigInt(numerator), BigInt(denominator));
};

/** The decimal form of a rational that has one. */
const decimalText = ({ numerator, denominator }: Rational): Option.Option<string> => {
  let rest = denominator;
  let places = 0;
  for (const prime of [2n, 5n]) {
    let count = 0;
    while (rest % prime === 0n) {
      rest /= prime;
      count++;
    }
    places = Math.max(places, count);
  }
  if (rest !== 1n) return Option.none();
  const digits = String(
    ((numerator < 0n ? -numerator : numerator) * 10n ** BigInt(places)) / denominator,
  ).padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  return Option.some(
    `${numerator < 0n ? '-' : ''}${whole}${places === 0 ? '' : '.'}${digits.slice(whole.length)}`,
  );
};

const numberValue = (value: Rational): Value =>
  Option.match(decimalText(value), {
    onNone: () => {
      const text = `${value.numerator}/${value.denominator}`;
      return {
        key: `${RATIONAL} ${text}`,
        space: RATIONAL,
        text,
        literal: new Term.Literal(text, owl.rational),
      };
    },
    onSome: (text) => ({
      key: `${DECIMAL} ${text}`,
      space: DECIMAL,
      text,
      literal: new Term.Literal(text, value.denominator === 1n ? xsd.integer : xsd.decimal),
    }),
  });

const isReal = (space: string): boolean => space === DECIMAL || space === RATIONAL;

const realOf = (value: Value): Rational =>
  value.space === DECIMAL ? ofDecimal(value.text) : ofRational(value.text);

// -----------------------------------------------------------------------------
// Sets of points on a line
// -----------------------------------------------------------------------------

/** A gap between points: just below `at`, or just above it. */
interface Cut {
  readonly at: Rational;
  readonly above: boolean;
}

/** The points between two cuts. */
type Span = readonly [Cut, Cut];

const below = (at: Rational): Cut => ({ at, above: false });
const above = (at: Rational): Cut => ({ at, above: true });

const compareCuts = (left: Cut, right: Cut): number =>
  compare(left.at, right.at) || Number(left.above) - Number(right.above);

const later = (left: Cut, right: Cut): Cut => (compareCuts(left, right) >= 0 ? left : right);
const earlier = (left: Cut, right: Cut): Cut => (compareCuts(left, right) <= 0 ? left : right);

const EVERYTHING: Span = [below(NEGATIVE_INFINITY), above(POSITIVE_INFINITY)];

const isEmptySpan = ([from, to]: Span): boolean => compareCuts(from, to) >= 0;

const intersect = ([from, to]: Span, [otherFrom, otherTo]: Span): Span => [
  later(from, otherFrom),
  earlier(to, otherTo),
];

const subtract = (spans: ReadonlyArray<Span>, hole: Span): ReadonlyArray<Span> =>
  isEmptySpan(hole)
    ? spans
    : spans.flatMap(([from, to]): ReadonlyArray<Span> =>
        [[from, earlier(to, hole[0])] as const, [later(from, hole[1]), to] as const].filter(
          (span) => !isEmptySpan(span),
        ),
      );

/** The points a facet allows, `cut` saying where a bound falls. */
const facetSpan = (name: string, at: Rational): Span => {
  if (name === 'minInclusive') return [below(at), EVERYTHING[1]];
  if (name === 'minExclusive') return [above(at), EVERYTHING[1]];
  if (name === 'maxInclusive') return [EVERYTHING[0], above(at)];
  return [EVERYTHING[0], below(at)];
};

// -----------------------------------------------------------------------------
// Doubles and floats
// -----------------------------------------------------------------------------

/** Numbers the values of a binary format in order: -0 is -1 and +0 is 0. */
interface Format {
  readonly datatype: Term.NamedNode;
  readonly toOrdinal: (value: number) => bigint;
  readonly fromOrdinal: (ordinal: bigint) => number;
}

const view = new DataView(new ArrayBuffer(8));

const format = (
  datatype: Term.NamedNode,
  write: (value: number) => bigint,
  read: (bits: bigint) => number,
  sign: bigint,
): Format => ({
  datatype,
  toOrdinal: (value) => {
    const bits = write(value);
    return bits >= sign ? sign - bits - 1n : bits;
  },
  fromOrdinal: (ordinal) => read(ordinal < 0n ? sign - ordinal - 1n : ordinal),
});

const DOUBLE = format(
  xsd.double,
  (value) => {
    view.setFloat64(0, value);
    return view.getBigUint64(0);
  },
  (bits) => {
    view.setBigUint64(0, bits);
    return view.getFloat64(0);
  },
  1n << 63n,
);

const FLOAT = format(
  xsd.float,
  (value) => {
    view.setFloat32(0, value);
    return BigInt(view.getUint32(0));
  },
  (bits) => {
    view.setUint32(0, Number(bits));
    return view.getFloat32(0);
  },
  1n << 31n,
);

const parseFloating = (text: string): number =>
  text === 'INF' ? Infinity : text === '-INF' ? -Infinity : Number(text);

const floatingText = (value: number): string =>
  Object.is(value, -0)
    ? '-0'
    : value === Infinity
      ? 'INF'
      : value === -Infinity
        ? '-INF'
        : String(value);

/** The ordinals a facet allows. Both zeros are equal in the order, though not identical. */
const floatingSpan = (facet: FacetValue, { toOrdinal }: Format): Span => {
  const value = parseFloating(facet.value.text);
  if (Number.isNaN(value)) return [EVERYTHING[1], EVERYTHING[0]];
  const isLower = facet.name === 'minInclusive' || facet.name === 'maxExclusive';
  return facetSpan(facet.name, integer(value === 0 ? (isLower ? -1n : 0n) : toOrdinal(value)));
};

// -----------------------------------------------------------------------------
// Dates and times
// -----------------------------------------------------------------------------

interface Instant {
  readonly seconds: Rational;
  readonly hasZone: boolean;
}

const DATE_TIME_PARTS =
  /^(-?\d+)-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d+))?(?:(Z)|([+-])(\d\d):(\d\d))?$/;

/** Days since 1970-01-01 in the proleptic Gregorian calendar, for a year of any size. */
const daysOf = (year: bigint, month: bigint, day: bigint): bigint => {
  const shifted = month <= 2n ? year - 1n : year;
  const era = (shifted >= 0n ? shifted : shifted - 399n) / 400n;
  const yearOfEra = shifted - era * 400n;
  const dayOfYear = (153n * (month > 2n ? month - 3n : month + 9n) + 2n) / 5n + day - 1n;
  return (
    era * 146_097n + yearOfEra * 365n + yearOfEra / 4n - yearOfEra / 100n + dayOfYear - 719_468n
  );
};

const instantOf = (text: string): Instant => {
  const parts = DATE_TIME_PARTS.exec(text) ?? [];
  const part = (index: number): bigint => BigInt(parts[index] ?? 0);
  const fraction = parts[7] ?? '';
  const offset = (part(10) * 60n + part(11)) * 60n * (parts[9] === '-' ? -1n : 1n);
  const whole =
    daysOf(part(1), part(2), part(3)) * 86_400n +
    (part(4) * 60n + part(5)) * 60n +
    part(6) -
    offset;
  const scale = 10n ** BigInt(fraction.length);
  return {
    seconds: rational(whole * scale + BigInt(fraction === '' ? 0 : fraction), scale),
    hasZone: parts[8] !== undefined || parts[9] !== undefined,
  };
};

/** A time without a timezone may be up to 14 hours off, so it compares only with times beyond that. */
const FOURTEEN_HOURS = 50_400n;

const instantSpan = (facet: FacetValue, hasZone: boolean): Span => {
  const bound = instantOf(facet.value.text);
  if (bound.hasZone === hasZone) return facetSpan(facet.name, bound.seconds);
  const isMin = facet.name.startsWith('min');
  const { numerator, denominator } = bound.seconds;
  return facetSpan(
    isMin ? 'minExclusive' : 'maxExclusive',
    rational(numerator + (isMin ? FOURTEEN_HOURS : -FOURTEEN_HOURS) * denominator, denominator),
  );
};

// -----------------------------------------------------------------------------
// Values
// -----------------------------------------------------------------------------

const RATIONAL_LEXICAL = /^[+-]?\d+\/0*[1-9]\d*$/;

/**
 * The value of a literal; `None` if it is ill-typed. A literal of a datatype
 * that is not supported is a value of its own.
 *
 * @internal
 */
export const valueOf = (literal: Term.Literal): Option.Option<Value> => {
  const datatype = literal.datatype.value;
  if (datatype === RATIONAL)
    return RATIONAL_LEXICAL.test(literal.value)
      ? Option.some({ ...numberValue(ofRational(literal.value.replace('+', ''))), literal })
      : Option.none();
  if (datatype === owl.real.value || datatype === rdfs.Literal.value) return Option.none();
  if (datatype === rdf.PlainLiteral.value) {
    const at = literal.value.lastIndexOf('@');
    const language = literal.value.slice(at + 1);
    return at < 0
      ? Option.none()
      : valueOf(Term.literal(literal.value.slice(0, at), language === '' ? xsd.string : language));
  }
  if (!supported.has(datatype))
    return Option.some({
      key: `${datatype} ${literal.value}`,
      space: datatype,
      text: literal.value,
      literal,
    });
  return Option.map(Datatypes.valueOf(literal), ({ space, text }) => ({
    key: `${space} ${text}`,
    space,
    text,
    literal,
  }));
};

const LEVELS: ReadonlyMap<string, number> = new Map([
  [DECIMAL, 1],
  [RATIONAL, 2],
  [owl.real.value, 3],
]);

const INTEGER_BOUNDS: ReadonlyMap<string, readonly [Rational, Rational]> = new Map(
  (
    [
      ['integer', NEGATIVE_INFINITY, POSITIVE_INFINITY],
      ['long', integer(-(1n << 63n)), integer((1n << 63n) - 1n)],
      ['int', integer(-(1n << 31n)), integer((1n << 31n) - 1n)],
      ['short', integer(-32_768n), integer(32_767n)],
      ['byte', integer(-128n), integer(127n)],
      ['nonNegativeInteger', integer(0n), POSITIVE_INFINITY],
      ['positiveInteger', integer(1n), POSITIVE_INFINITY],
      ['nonPositiveInteger', NEGATIVE_INFINITY, integer(0n)],
      ['negativeInteger', NEGATIVE_INFINITY, integer(-1n)],
      ['unsignedLong', integer(0n), integer((1n << 64n) - 1n)],
      ['unsignedInt', integer(0n), integer((1n << 32n) - 1n)],
      ['unsignedShort', integer(0n), integer(65_535n)],
      ['unsignedByte', integer(0n), integer(255n)],
    ] as const
  ).map(([local, min, max]) => [xsd.base + local, [min, max]] as const),
);

const localName = (datatype: string): string =>
  datatype.startsWith(xsd.base) ? datatype.slice(xsd.base.length) : datatype;

/** The primitive value space a datatype is in; the reals are one. */
const spaceOf = (datatype: string): string => {
  if (LEVELS.has(datatype) || INTEGER_BOUNDS.has(datatype)) return DECIMAL;
  if (Strings.derived.has(localName(datatype))) return STRING;
  if (datatype === xsd.dateTimeStamp.value) return DATE_TIME;
  return datatype === xsd.yearMonthDuration.value || datatype === xsd.dayTimeDuration.value
    ? xsd.duration.value
    : datatype;
};

const isOfType = (datatype: string, value: Value): boolean => {
  if (datatype === rdfs.Literal.value) return true;
  if (LEVELS.has(datatype) && datatype !== DECIMAL)
    return value.space === DECIMAL || value.space === RATIONAL;
  return supported.has(datatype) ? Datatypes.contains(datatype, value) : value.space === datatype;
};

/** Lengths and patterns are about characters, not UTF-16 code units. */
const codePoints = (text: string): ReadonlyArray<number> =>
  Array.fromIterable(text).map((char) => char.codePointAt(0) ?? 0);

const lengthOf = (value: Value): number => {
  if (value.space === xsd.hexBinary.value) return value.text.length / 2;
  if (value.space === xsd.base64Binary.value)
    return Math.floor((value.text.replaceAll('=', '').length * 3) / 4);
  return codePoints(value.literal.value).length;
};

const matchesPattern = (text: string, source: string): boolean =>
  Option.match(Strings.pattern(source), {
    onNone: () => true,
    onSome: (machine) =>
      machine.accepts(
        codePoints(text).reduce((state, char) => machine.step(state, char), machine.start),
      ),
  });

const within = ([from, to]: Span, at: Rational): boolean =>
  compareCuts(from, below(at)) <= 0 && compareCuts(above(at), to) <= 0;

const satisfiesFacet = (value: Value, facet: FacetValue): boolean => {
  const { name } = facet;
  const { text } = facet.value;
  if (name === 'length') return lengthOf(value) === Number(text);
  if (name === 'minLength') return lengthOf(value) >= Number(text);
  if (name === 'maxLength') return lengthOf(value) <= Number(text);
  if (name === 'pattern') return matchesPattern(value.literal.value, text);
  if (name === 'langRange') {
    const language = value.literal.language.toLowerCase();
    const range = text.toLowerCase();
    return range === '*' ? language !== '' : language === range || language.startsWith(`${range}-`);
  }
  if (isReal(value.space)) return within(facetSpan(name, realOf(facet.value)), realOf(value));
  if (value.space === DATE_TIME) {
    const instant = instantOf(value.text);
    return within(instantSpan(facet, instant.hasZone), instant.seconds);
  }
  const binary = value.space === FLOAT.datatype.value ? FLOAT : DOUBLE;
  const number = parseFloating(value.text);
  return (
    !Number.isNaN(number) && within(floatingSpan(facet, binary), integer(binary.toOrdinal(number)))
  );
};

/**
 * Whether a value is in a data range.
 *
 * @internal
 */
export const contains = (atom: Atom, value: Value): boolean =>
  Predicate.isTagged(atom, 'OneOf')
    ? atom.values.has(value.key)
    : isOfType(atom.datatype, value) && atom.facets.every((facet) => satisfiesFacet(value, facet));

const ORDERED = new Set(['minInclusive', 'maxInclusive', 'minExclusive', 'maxExclusive']);
const SIZED = new Set(['length', 'minLength', 'maxLength']);

/**
 * Whether OWL 2 gives a datatype this facet, with such a value.
 *
 * @internal
 */
export const allowsFacet = (datatype: string, { name, value }: FacetValue): boolean => {
  const space = spaceOf(datatype);
  if (ORDERED.has(name))
    return (
      (space === DECIMAL && isReal(value.space)) ||
      ((space === DATE_TIME || space === xsd.double.value || space === xsd.float.value) &&
        value.space === space)
    );
  const isText = space === STRING || space === xsd.anyURI.value || space === rdf.langString.value;
  if (SIZED.has(name))
    return (
      (isText || space === xsd.hexBinary.value || space === xsd.base64Binary.value) &&
      /^\d{1,9}$/.test(value.text)
    );
  if (name === 'pattern') return isText && Option.isSome(Strings.pattern(value.text));
  return name === 'langRange' && space === rdf.langString.value;
};

// -----------------------------------------------------------------------------
// Members
// -----------------------------------------------------------------------------

/** The type atoms a value must satisfy, those it must not, and the values it must not be. */
interface Demand {
  readonly types: ReadonlyArray<TypeAtom>;
  readonly barred: ReadonlyArray<TypeAtom>;
  readonly excluded: ReadonlySet<string>;
  readonly count: number;
}

/** All the values there are, or `None` for at least as many as were asked for. */
type Members = Option.Option<ReadonlyArray<Value>>;

const MANY: Members = Option.none();
const NONE: Members = Option.some([]);

const ofLiterals = (literals: ReadonlyArray<Term.Literal>): Members =>
  Option.some(Array.getSomes(literals.map(valueOf)));

const floor = ({ numerator, denominator }: Rational): bigint =>
  numerator >= 0n ? numerator / denominator : -((-numerator + denominator - 1n) / denominator);

const isWhole = ({ denominator }: Rational): boolean => denominator === 1n;

/** How many whole numbers a span holds is what bounds the search: `None` for more than `limit`. */
const integersIn = ([from, to]: Span, limit: number): Option.Option<ReadonlyArray<bigint>> => {
  if (from.at.denominator === 0n || to.at.denominator === 0n) return Option.none();
  const first = isWhole(from.at) && !from.above ? from.at.numerator : floor(from.at) + 1n;
  const last = isWhole(to.at) && !to.above ? to.at.numerator - 1n : floor(to.at);
  if (last - first >= BigInt(limit)) return Option.none();
  const count = last < first ? 0 : Number(last - first) + 1;
  return Option.some(Array.makeBy(count, (index) => first + BigInt(index)).slice(0, count));
};

const isPoint = ([from, to]: Span): boolean => compare(from.at, to.at) === 0;

const spanOfReal = ({ datatype, facets }: TypeAtom): Span => {
  const [min, max] = INTEGER_BOUNDS.get(datatype) ?? [NEGATIVE_INFINITY, POSITIVE_INFINITY];
  return facets.reduce<Span>(
    (span, facet) => intersect(span, facetSpan(facet.name, realOf(facet.value))),
    [below(min), above(max)],
  );
};

const levelOf = ({ datatype }: TypeAtom): number => LEVELS.get(datatype) ?? 0;

/** Which of the four sets that make up the reals a point is in, other than the irrationals. */
const layerOf = (at: Rational): number => {
  if (isWhole(at)) return 0;
  return Option.isSome(decimalText(at)) ? 1 : 2;
};

/** The numbers of one layer in a span. */
const membersIn = (span: Span, layer: number, limit: number): Members => {
  if (layer === 0)
    return Option.map(integersIn(span, limit), (integers) =>
      integers.map((value) => numberValue(integer(value))),
    );
  if (!isPoint(span)) return MANY;
  const [{ at }] = span;
  return layerOf(at) === layer ? Option.some([numberValue(at)]) : NONE;
};

/**
 * The reals fall into four sets: the integers, and what each of the decimals,
 * the rationals and the reals adds. Each but the first is dense, so an
 * interval holds infinitely many or is a point.
 */
const reals = ({ types, barred, excluded, count }: Demand): Members => {
  const span = types.map(spanOfReal).reduce(intersect, EVERYTHING);
  const level = types.reduce((least, atom) => Math.min(least, levelOf(atom)), 3);
  return Option.map(
    Option.all(
      Array.range(0, level).flatMap((layer) =>
        barred
          .filter((atom) => levelOf(atom) >= layer)
          .map(spanOfReal)
          .reduce(subtract, isEmptySpan(span) ? [] : [span])
          .map((part) => membersIn(part, layer, count + excluded.size)),
      ),
    ),
    Array.flatten,
  );
};

const isUnfaceted = ({ facets }: TypeAtom): boolean => Array.isReadonlyArrayEmpty(facets);

const floats = (binary: Format, { types, barred, excluded, count }: Demand): Members => {
  const range: Span = [
    below(integer(binary.toOrdinal(-Infinity))),
    above(integer(binary.toOrdinal(Infinity))),
  ];
  const spanOf = ({ facets }: TypeAtom): Span =>
    facets.reduce<Span>((span, facet) => intersect(span, floatingSpan(facet, binary)), range);
  const span = types.map(spanOf).reduce(intersect, range);
  const spans = barred.map(spanOf).reduce(subtract, isEmptySpan(span) ? [] : [span]);
  const literals: Array<Term.Literal> = [];
  // A facet never allows NaN.
  if (types.every(isUnfaceted) && !barred.some(isUnfaceted))
    literals.push(new Term.Literal('NaN', binary.datatype));
  for (const part of spans) {
    const ordinals = integersIn(part, count + excluded.size);
    if (Option.isNone(ordinals)) return MANY;
    literals.push(
      ...ordinals.value.map(
        (ordinal) => new Term.Literal(floatingText(binary.fromOrdinal(ordinal)), binary.datatype),
      ),
    );
  }
  return ofLiterals(literals);
};

const dateTimes = ({ types, barred }: Demand): Members => {
  const spansOf = (hasZone: boolean): ReadonlyArray<Span> => {
    const covers = ({ datatype }: TypeAtom): boolean => hasZone || datatype === DATE_TIME;
    if (!types.every(covers)) return [];
    const spanOf = ({ facets }: TypeAtom): Span =>
      facets.reduce<Span>(
        (span, facet) => intersect(span, instantSpan(facet, hasZone)),
        EVERYTHING,
      );
    const span = types.map(spanOf).reduce(intersect, EVERYTHING);
    return barred
      .filter(covers)
      .map(spanOf)
      .reduce(subtract, isEmptySpan(span) ? [] : [span]);
  };
  // One instant has a value for each of the 1,681 timezones.
  if (Array.isReadonlyArrayNonEmpty(spansOf(true))) return MANY;
  const local = spansOf(false);
  if (!local.every(isPoint)) return MANY;
  // A point is a bound of some facet, whose own value it then is.
  return Option.some(
    local.flatMap(([{ at }]) =>
      Array.fromOption(
        Array.findFirst(
          [...types, ...barred].flatMap(({ facets }) => facets.map(({ value }) => value)),
          (value) => {
            const instant = instantOf(value.text);
            return !instant.hasZone && compare(instant.seconds, at) === 0;
          },
        ),
      ),
    ),
  );
};

const machineOf = ({ name, value }: FacetValue): Option.Option<Strings.Machine> => {
  const size = Number(value.text);
  if (name === 'length') return Option.some(Strings.length(size, size));
  if (name === 'minLength') return Option.some(Strings.length(size, Infinity));
  if (name === 'maxLength') return Option.some(Strings.length(0, size));
  return Strings.pattern(value.text);
};

const constraint =
  (space: Term.NamedNode, positive: boolean) =>
  (atom: TypeAtom): Strings.Constraint => ({
    positive,
    machines: [
      Strings.ofDatatype(space === xsd.string ? localName(atom.datatype) : 'string'),
      ...Array.getSomes(atom.facets.map(machineOf)),
    ],
  });

const strings = (datatype: Term.NamedNode, { types, barred, excluded, count }: Demand): Members => {
  // The string datatypes nest, but for a few pairs, and each pair shares infinitely many.
  if (
    Array.isReadonlyArrayEmpty(barred) &&
    types.every(({ facets }) => Array.isReadonlyArrayEmpty(facets))
  )
    return MANY;
  return Option.flatMap(
    Strings.members(
      [...types.map(constraint(datatype, true)), ...barred.map(constraint(datatype, false))],
      count + excluded.size,
    ),
    (texts) =>
      texts.length < count + excluded.size
        ? ofLiterals(texts.map((text) => new Term.Literal(text, datatype)))
        : MANY,
  );
};

const allows = (atom: TypeAtom, size: number): boolean =>
  atom.facets.every(({ name, value }) => {
    const bound = Number(value.text);
    return name === 'length'
      ? size === bound
      : name === 'minLength'
        ? size >= bound
        : size <= bound;
  });

const binaries = (
  datatype: Term.NamedNode,
  encode: (byte: number) => string,
  { types, barred }: Demand,
): Members => {
  const isAllowed = (size: number): boolean =>
    types.every((atom) => allows(atom, size)) && !barred.some((atom) => allows(atom, size));
  // What is allowed changes only at a facet's bound.
  const sizes = [...types, ...barred]
    .flatMap(({ facets }) => facets.map(({ value }) => Number(value.text)))
    .flatMap((bound) => [bound - 1, bound, bound + 1]);
  // There are 65,536 values of two bytes, more than are ever asked for.
  if ([2, ...sizes].some((size) => size >= 2 && isAllowed(size))) return MANY;
  return ofLiterals([
    ...(isAllowed(0) ? [new Term.Literal('', datatype)] : []),
    ...(isAllowed(1) ? Array.makeBy(256, (byte) => new Term.Literal(encode(byte), datatype)) : []),
  ]);
};

const booleans = (): Members =>
  ofLiterals(['true', 'false'].map((text) => new Term.Literal(text, xsd.boolean)));

const covers = (outer: string, inner: string): boolean =>
  outer === inner || outer === spaceOf(inner);

/** A datatype whose values are not counted: it has many, or none that are allowed. */
const uncounted = ({ types, barred }: Demand): Members => {
  const isEmpty =
    types.some((atom) =>
      barred.some(
        (other) =>
          Array.isReadonlyArrayEmpty(other.facets) && covers(other.datatype, atom.datatype),
      ),
    ) ||
    types.some((atom) =>
      types.some(
        (other) =>
          supported.has(atom.datatype) &&
          supported.has(other.datatype) &&
          Datatypes.disjoint(atom.datatype, other.datatype),
      ),
    );
  return isEmpty ? NONE : MANY;
};

/**
 * By the local name of the primitive datatype. Reading `xsd` here would run
 * when the module loads, and so keep all of this in an app that doesn't use it.
 */
const spaces: ReadonlyMap<string, (demand: Demand) => Members> = new Map([
  ['decimal', reals],
  ['double', (demand) => floats(DOUBLE, demand)],
  ['float', (demand) => floats(FLOAT, demand)],
  ['boolean', booleans],
  ['dateTime', dateTimes],
  ['string', (demand) => strings(xsd.string, demand)],
  ['anyURI', (demand) => strings(xsd.anyURI, demand)],
  [
    'hexBinary',
    (demand) =>
      binaries(xsd.hexBinary, (byte) => byte.toString(16).toUpperCase().padStart(2, '0'), demand),
  ],
  [
    'base64Binary',
    (demand) => binaries(xsd.base64Binary, (byte) => btoa(String.fromCharCode(byte)), demand),
  ],
]);

/**
 * The values in every range of `positive` and none of `negative`: all of them
 * if there are fewer than `count`, and otherwise `None`.
 *
 * @internal
 */
export const members = (
  positive: ReadonlyArray<Atom>,
  negative: ReadonlyArray<Atom>,
  count: number,
): Members => {
  const isAllowed = (value: Value): boolean =>
    positive.every((atom) => contains(atom, value)) &&
    !negative.some((atom) => contains(atom, value));
  const limit = (values: ReadonlyArray<Value>): Members => {
    const allowed = values.filter(isAllowed);
    return allowed.length < count ? Option.some(allowed) : MANY;
  };
  for (const atom of positive)
    if (Predicate.isTagged(atom, 'OneOf')) return limit([...atom.values.values()]);
  const types = positive.filter((atom) => Predicate.isTagged(atom, 'Type'));
  const [first] = types;
  // Only a negation, or nothing, constrains it: OWL lets there be further values.
  if (first === undefined) return MANY;
  const space = spaceOf(first.datatype);
  if (types.some((atom) => spaceOf(atom.datatype) !== space)) return NONE;
  const barred = negative
    .filter((atom) => Predicate.isTagged(atom, 'Type'))
    .filter((atom) => spaceOf(atom.datatype) === space);
  const excluded = new Set(
    negative.flatMap((atom) => (Predicate.isTagged(atom, 'OneOf') ? [...atom.values.keys()] : [])),
  );
  return Option.flatMap(
    (spaces.get(localName(space)) ?? uncounted)({ types, barred, excluded, count }),
    limit,
  );
};

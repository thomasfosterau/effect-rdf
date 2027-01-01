/**
 * The built-in functions and predicates of RIF Datatypes and Built-Ins
 * (https://www.w3.org/TR/rif-dtb/).
 *
 * RIF leaves what a built-in does outside its domain unspecified. Here it
 * throws an `EvalFailure`, and the engine takes the condition to be false.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as BigDecimal from 'effect/BigDecimal';
import * as DateTime from 'effect/DateTime';
import * as Base64 from 'effect/encoding/Base64';
import * as Hex from 'effect/encoding/Hex';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Datatypes from '../../internal/datatypes.ts';
import * as Iri from '../../Iri.ts';
import { builtIns as sparql, type BuiltIn, cast as sparqlCast } from '../../sparql/Functions.ts';
import { Bindings } from '../../sparql/Bindings.ts';
import * as V from '../../sparql/internal/values.ts';
import * as Term from '../../Term.ts';
import { rdf, xsd } from '../../Vocab.ts';
import * as Xsd from '../../Xsd.ts';
import { lazy } from './lazy.ts';
import { escapeHtmlUri, iriToUri, matchesLanguageRange } from './strings.ts';
import * as Temporal from './temporal.ts';
import { LimitExceeded, type Value, type Values } from './values.ts';
import { FUNCTION, PLAIN_LITERAL, PREDICATE, XML_LITERAL } from './vocabulary.ts';

/** @internal */
export interface Context {
  readonly values: Values;
  /** Counts work that grows with the size of a value. */
  readonly charge: (steps: number) => void;
}

type Args = ReadonlyArray<Value>;

/** @internal */
export interface BuiltInOf<A> {
  /** The fewest and the most arguments it takes. */
  readonly arity: readonly [number, number];
  readonly apply: (args: Args, context: Context) => A;
}

const MAX_TEXT = 1_000_000;
/** Arithmetic on more digits than this takes longer than a step should. */
const MAX_DIGITS = 50_000;
const MAX_REPLACED = 10_000_000;

const tooLong = (what: string): never => {
  throw new LimitExceeded(`A rule made ${what} that is too long`);
};

// Arguments

const argument = (args: Args, index: number): Value => args[index] ?? V.fail('Missing argument');

const literalAt = (args: Args, index: number): Term.Literal => {
  const value = argument(args, index);
  return Predicate.isTagged(value, 'Term') && Term.isLiteral(value.term)
    ? value.term
    : V.fail('Expected a literal');
};

/** What a literal of the value space `space` denotes. */
const textAt = (args: Args, index: number, space: string): string => {
  const value = argument(args, index);
  const literal = Predicate.isTagged(value, 'Term') ? value.literal : Option.none();
  return Option.isSome(literal) && literal.value.space === space
    ? literal.value.text
    : V.fail(`Expected a value of <${space}>`);
};

const stringAt = (args: Args, index: number): string => textAt(args, index, xsd.string.value);

const numberAt = (args: Args, index: number): V.Num => {
  const literal = literalAt(args, index);
  if (literal.value.length > MAX_DIGITS) return tooLong('a number');
  return V.requireNum(literal);
};

const integerAt = (args: Args, index: number): number => {
  const value = argument(args, index);
  return isIn(xsd.integer.value, value)
    ? Number(textAt(args, index, xsd.decimal.value))
    : V.fail('Expected an integer');
};

const momentAt =
  (kind: Temporal.Kind) =>
  (args: Args, index: number): Temporal.Moment =>
    Temporal.readMoment(kind, textAt(args, index, xsd[kind].value));

type DurationKind = 'yearMonthDuration' | 'dayTimeDuration';

const durationAt =
  (...kinds: ReadonlyArray<DurationKind>) =>
  (args: Args, index: number): Temporal.Duration => {
    const text = textAt(args, index, xsd.duration.value);
    if (text.length > MAX_DIGITS) return tooLong('a duration');
    return kinds.some((kind) => isIn(xsd[kind].value, argument(args, index)))
      ? Temporal.readDuration(text)
      : V.fail(`Expected an ${kinds.join(' or ')}`);
  };

const listAt = (args: Args, index: number, { values, charge }: Context): ReadonlyArray<Value> => {
  const value = argument(args, index);
  if (Predicate.isTagged(value, 'List')) charge(value.length);
  return Option.getOrElse(values.items(value), () => V.fail('Expected a list'));
};

// Results

const literal = (term: Term.Literal, { values, charge }: Context): Value => {
  if (term.value.length > MAX_TEXT) return tooLong('a literal');
  charge(term.value.length);
  return values.of(term);
};

const integer = (count: bigint | number, context: Context): Value =>
  literal(new Term.Literal(String(count), xsd.integer), context);

const list = (items: ReadonlyArray<Value>, { values, charge }: Context): Value => {
  charge(items.length);
  return values.list(items);
};

// Datatypes

/** Whether a value is in the value space of a datatype. */
const isIn = (datatype: string, value: Value): boolean =>
  Predicate.isTagged(value, 'Term') &&
  Option.exists(value.literal, (known) =>
    datatype === PLAIN_LITERAL
      ? known.space === xsd.string.value || known.space === rdf.langString.value
      : datatype === XML_LITERAL
        ? known.space === XML_LITERAL
        : Datatypes.contains(datatype, known),
  );

const isLiteralValue = (value: Value): boolean =>
  Predicate.isTagged(value, 'Term') && Option.isSome(value.literal);

interface Named {
  readonly name: string;
  readonly iri: string;
}

/** The datatypes RIF requires, by the name their guards and casts have. */
const datatypes = (): ReadonlyArray<Named> =>
  [
    'anyURI',
    'base64Binary',
    'boolean',
    'date',
    'dateTime',
    'dateTimeStamp',
    'double',
    'float',
    'hexBinary',
    'decimal',
    'integer',
    'long',
    'int',
    'short',
    'byte',
    'nonNegativeInteger',
    'positiveInteger',
    'unsignedLong',
    'unsignedInt',
    'unsignedShort',
    'unsignedByte',
    'nonPositiveInteger',
    'negativeInteger',
    'string',
    'normalizedString',
    'token',
    'language',
    'Name',
    'NCName',
    'NMTOKEN',
    'time',
    'dayTimeDuration',
    'yearMonthDuration',
  ].map((name) => ({ name, iri: xsd.base + name }));

const guarded = (): ReadonlyArray<Named> => [
  ...datatypes(),
  { name: 'PlainLiteral', iri: PLAIN_LITERAL },
  { name: 'XMLLiteral', iri: XML_LITERAL },
];

/** A value as `xs:string` casts it. */
const stringOf = (args: Args, index: number): string => {
  const value = argument(args, index);
  const term = literalAt(args, index);
  if (term.language !== '') return V.fail('Cannot cast a language-tagged string');
  if (!Predicate.isTagged(value, 'Term') || Option.isNone(value.literal))
    return V.fail('Cannot cast');
  return term.datatype.value === xsd.hexBinary.value
    ? value.literal.value.text
    : sparqlCast(xsd.string.value, term).value;
};

const SPACES = /[ \t\n\r]+/g;

const bytesOf = (args: Args, from: string, to: string): Option.Option<string> => {
  const { datatype, value } = literalAt(args, 0);
  if (datatype.value !== from) return Option.none();
  const bytes =
    from === xsd.hexBinary.value ? Hex.decode(value) : Base64.decode(value.replaceAll(' ', ''));
  return Option.map(Result.getSuccess(bytes), (decoded) =>
    to === xsd.hexBinary.value ? Hex.encode(decoded).toUpperCase() : Base64.encode(decoded),
  );
};

const momentOf = (args: Args, kind: Temporal.Kind): Option.Option<Temporal.Moment> => {
  const from = literalAt(args, 0).datatype.value;
  return from === xsd.dateTime.value || from === xsd.dateTimeStamp.value
    ? Option.some({ ...momentAt('dateTime')(args, 0), kind })
    : from === xsd.date.value && kind === 'dateTime'
      ? Option.some({ ...momentAt('date')(args, 0), kind })
      : Option.none();
};

type Cast = (args: Args) => Term.Literal;

const castToBytes =
  (to: Term.NamedNode, other: Term.NamedNode): Cast =>
  (args) =>
    new Term.Literal(
      Option.getOrElse(bytesOf(args, other.value, to.value), () => stringAt(args, 0).trim()),
      to,
    );

const castToMoment =
  (kind: Temporal.Kind): Cast =>
  (args) =>
    Option.match(momentOf(args, kind), {
      onNone: () => castAsSparql(xsd[kind].value, args),
      onSome: (moment) =>
        Temporal.momentLiteral(
          kind === 'date' ? { ...moment, second: BigDecimal.fromBigInt(0n) } : moment,
        ),
    });

/** Nothing is shared between the two kinds of duration, so nothing is left of the other one. */
const castToDuration =
  (to: Term.NamedNode, other: Term.NamedNode, none: Term.Literal): Cast =>
  (args) =>
    isIn(other.value, argument(args, 0)) ? none : castAsSparql(to.value, args);

const castAsSparql = (datatype: string, args: Args): Term.Literal => {
  const from = literalAt(args, 0);
  const isText = isIn(xsd.string.value, argument(args, 0));
  return sparqlCast(datatype, isText ? V.simple(from.value) : from);
};

const collapsed =
  (to: Term.NamedNode): Cast =>
  (args) =>
    new Term.Literal(stringOf(args, 0).replace(SPACES, ' ').trim(), to);

const castToString: Cast = (args) => V.simple(stringOf(args, 0));

/** The casts that SPARQL doesn't have, or has otherwise, by datatype. */
const casts = lazy(
  (): ReadonlyMap<string, Cast> =>
    new Map<string, Cast>([
      [xsd.string.value, castToString],
      [PLAIN_LITERAL, castToString],
      [XML_LITERAL, (args) => new Term.Literal(stringAt(args, 0), Term.namedNode(XML_LITERAL))],
      [
        xsd.normalizedString.value,
        (args) =>
          new Term.Literal(stringOf(args, 0).replace(/[\t\n\r]/g, ' '), xsd.normalizedString),
      ],
      ...[xsd.token, xsd.language, xsd.Name, xsd.NCName, xsd.NMTOKEN].map(
        (to) => [to.value, collapsed(to)] as const,
      ),
      [xsd.hexBinary.value, castToBytes(xsd.hexBinary, xsd.base64Binary)],
      [xsd.base64Binary.value, castToBytes(xsd.base64Binary, xsd.hexBinary)],
      [xsd.date.value, castToMoment('date')],
      [xsd.time.value, castToMoment('time')],
      [xsd.dateTime.value, castToMoment('dateTime')],
      [
        xsd.dateTimeStamp.value,
        (args) => new Term.Literal(castToMoment('dateTime')(args).value, xsd.dateTimeStamp),
      ],
      [
        xsd.yearMonthDuration.value,
        castToDuration(xsd.yearMonthDuration, xsd.dayTimeDuration, Temporal.monthsLiteral(0n)),
      ],
      [
        xsd.dayTimeDuration.value,
        castToDuration(
          xsd.dayTimeDuration,
          xsd.yearMonthDuration,
          Temporal.secondsLiteral(BigDecimal.fromBigInt(0n)),
        ),
      ],
    ]),
);

const cast = (datatype: string): BuiltInOf<Value> => ({
  arity: [1, 1],
  apply: (args, context) => {
    const value = argument(args, 0);
    if (isIn(datatype, value)) return value;
    const from = literalAt(args, 0);
    if (from.value.length > MAX_TEXT) return tooLong('a literal');
    const made = casts().get(datatype)?.(args) ?? castAsSparql(datatype, args);
    const result = literal(made, context);
    return isIn(datatype, result) ? result : V.fail(`Cannot cast to <${datatype}>`);
  },
});

// Strings

const EVALUATION = {
  now: DateTime.toDateUtc(DateTime.makeUnsafe(0)),
  random: () => 0,
  blankNode: () => Term.blankNode(),
};

/** A SPARQL function of strings; the arguments in `numbers` are numbers. */
const callSparql = (
  apply: Option.Option<BuiltIn>,
  args: Args,
  numbers: ReadonlyArray<number> = [],
): Term.Literal => {
  const terms = args.map((_, index) =>
    numbers.includes(index) ? V.numLiteral(numberAt(args, index)) : V.simple(stringAt(args, index)),
  );
  const result = Option.match(apply, {
    onNone: () => V.fail('No such function'),
    onSome: (run) => run(terms, EVALUATION, new Bindings(new Map())),
  });
  return Term.isLiteral(result) ? result : V.fail('Expected a literal');
};

const stringFunction = (
  arity: readonly [number, number],
  name: keyof typeof sparql,
  numbers: ReadonlyArray<number> = [],
): BuiltInOf<Value> => ({
  arity,
  apply: (args, context) =>
    literal(callSparql(Option.fromUndefinedOr(sparql[name]), args, numbers), context),
});

const textFunction = (transform: (text: string) => string): BuiltInOf<Value> => ({
  arity: [1, 1],
  apply: (args, context) => literal(V.simple(transform(stringAt(args, 0))), context),
});

const stringTest = (
  arity: readonly [number, number],
  name: keyof typeof sparql,
): BuiltInOf<boolean> => ({
  arity,
  apply: (args, { charge }) => {
    charge(stringAt(args, 0).length);
    return callSparql(Option.fromUndefinedOr(sparql[name]), args) === V.TRUE;
  },
});

/** Fails for a collation: RIF names none. */
const withoutCollation = <A>(builtIn: BuiltInOf<A>): BuiltInOf<A> => ({
  arity: [2, 3],
  apply: (args, context) =>
    args.length === 2 ? builtIn.apply(args, context) : V.fail('Unknown collation'),
});

const binary = <A, B>(
  at: (args: Args, index: number) => A,
  apply: (left: A, right: A, context: Context) => B,
): BuiltInOf<B> => ({
  arity: [2, 2],
  apply: (args, context) => apply(at(args, 0), at(args, 1), context),
});

const replace: BuiltInOf<Value> = {
  arity: [3, 4],
  apply: (args, context) => {
    const worst = (stringAt(args, 0).length + 1) * (stringAt(args, 2).length + 1);
    if (worst > MAX_REPLACED) return tooLong('a string');
    context.charge(stringAt(args, 0).length);
    return literal(callSparql(Option.fromUndefinedOr(sparql.REPLACE), args), context);
  },
};

const plainAt = (args: Args, index: number): Term.Literal =>
  isIn(PLAIN_LITERAL, argument(args, index))
    ? literalAt(args, index)
    : V.fail('Expected a plain literal');

// Numbers

const truncated = (left: V.Num, right: V.Num): bigint => {
  if (left.kind === V.INTEGER && right.kind === V.INTEGER)
    return right.v === 0n ? V.fail('Division by zero') : left.v / right.v;
  const quotient = Temporal.divide(Temporal.exact(left), Temporal.exact(right));
  return BigInt(Xsd.canonicalDecimal(BigDecimal.truncate(quotient)).split('.')[0] ?? '0');
};

const modulo = (left: V.Num, right: V.Num): V.Num => {
  const kind = Math.max(left.kind, right.kind);
  const first = V.promote(left, kind);
  const second = V.promote(right, kind);
  if (first.kind === V.INTEGER && second.kind === V.INTEGER)
    return second.v === 0n ? V.fail('Division by zero') : { kind: 0, v: first.v % second.v };
  if (first.kind === V.DECIMAL && second.kind === V.DECIMAL)
    return {
      kind: 1,
      v: Option.getOrElse(BigDecimal.remainder(first.v, second.v), () =>
        V.fail('Division by zero'),
      ),
    };
  const rest = V.toNumber(first) % V.toNumber(second);
  return kind === V.FLOAT ? { kind: 2, v: Math.fround(rest) } : { kind: 3, v: rest };
};

const numeric = (apply: (left: V.Num, right: V.Num) => V.Num | Term.Literal) =>
  binary(numberAt, (left, right, context) => {
    const result = apply(left, right);
    return literal('kind' in result ? V.numLiteral(result) : result, context);
  });

const arithmetic = (op: '+' | '-' | '*' | '/'): BuiltInOf<Value> =>
  numeric((left, right) => V.arithmetic(op, V.numLiteral(left), V.numLiteral(right)));

const integerDivide = binary(numberAt, (left, right, context) =>
  integer(truncated(left, right), context),
);

const numericMod = numeric(modulo);

// Dates, times and durations

const ofMoment = (
  kind: Temporal.Kind,
  part: (moment: Temporal.Moment) => bigint | BigDecimal.BigDecimal | Term.Literal,
): BuiltInOf<Value> => ({
  arity: [1, 1],
  apply: (args, context) => numberOrLiteral(part(momentAt(kind)(args, 0)), context),
});

const numberOrLiteral = (
  result: bigint | BigDecimal.BigDecimal | Term.Literal,
  context: Context,
): Value =>
  Predicate.isBigInt(result)
    ? integer(result, context)
    : literal(
        BigDecimal.isBigDecimal(result) ? V.numLiteral({ kind: 1, v: result }) : result,
        context,
      );

const timezone = ({ zone }: Temporal.Moment): Term.Literal =>
  Option.match(zone, {
    onNone: () => V.fail('No timezone'),
    onSome: (minutes) => Temporal.secondsLiteral(BigDecimal.fromNumberUnsafe(minutes * 60)),
  });

const between = (kind: Temporal.Kind): BuiltInOf<Value> =>
  binary(momentAt(kind), (left, right, context) =>
    literal(
      Temporal.secondsLiteral(
        Option.getOrElse(Temporal.between(left, right), () => V.fail('No timezone')),
      ),
      context,
    ),
  );

const shift = (kind: Temporal.Kind, by: DurationKind, sign: 1n | -1n): BuiltInOf<Value> => ({
  arity: [2, 2],
  apply: (args, context) => {
    const moment = momentAt(kind)(args, 0);
    const { months, seconds } = durationAt(by)(args, 1);
    return literal(
      Temporal.momentLiteral(
        by === 'yearMonthDuration'
          ? Temporal.addMonths(moment, months * sign)
          : Temporal.addSeconds(moment, BigDecimal.multiply(seconds, BigDecimal.fromBigInt(sign))),
      ),
      context,
    );
  },
});

const ofDuration = (
  kind: DurationKind,
  part: (duration: Temporal.Duration) => bigint | BigDecimal.BigDecimal,
): BuiltInOf<Value> => ({
  arity: [1, 1],
  apply: (args, context) => numberOrLiteral(part(durationAt(kind)(args, 0)), context),
});

const secondParts = ({ seconds }: Temporal.Duration) => {
  const whole = BigInt(Xsd.canonicalDecimal(BigDecimal.truncate(seconds)).split('.')[0] ?? '0');
  return {
    days: whole / 86400n,
    hours: (whole / 3600n) % 24n,
    minutes: (whole / 60n) % 60n,
    seconds: BigDecimal.subtract(seconds, BigDecimal.fromBigInt(whole - (whole % 60n))),
  };
};

const sumOfDurations = (kind: DurationKind, sign: 1n | -1n): BuiltInOf<Value> =>
  binary(durationAt(kind), (left, right, context) =>
    literal(
      kind === 'yearMonthDuration'
        ? Temporal.monthsLiteral(left.months + right.months * sign)
        : Temporal.secondsLiteral(
            BigDecimal.sum(
              left.seconds,
              BigDecimal.multiply(right.seconds, BigDecimal.fromBigInt(sign)),
            ),
          ),
      context,
    ),
  );

const scaleDuration = (
  kind: DurationKind,
  scale: (size: BigDecimal.BigDecimal, by: BigDecimal.BigDecimal) => BigDecimal.BigDecimal,
): BuiltInOf<Value> => ({
  arity: [2, 2],
  apply: (args, context) => {
    const { months, seconds } = durationAt(kind)(args, 0);
    const by = Temporal.exact(numberAt(args, 1));
    return literal(
      kind === 'yearMonthDuration'
        ? Temporal.monthsLiteral(Temporal.round(scale(BigDecimal.fromBigInt(months), by)))
        : Temporal.secondsLiteral(scale(seconds, by)),
      context,
    );
  },
});

const ratio = (kind: DurationKind): BuiltInOf<Value> =>
  binary(durationAt(kind), (left, right, context) =>
    numberOrLiteral(
      kind === 'yearMonthDuration'
        ? Temporal.divide(BigDecimal.fromBigInt(left.months), BigDecimal.fromBigInt(right.months))
        : Temporal.divide(left.seconds, right.seconds),
      context,
    ),
  );

// Lists

const listFunction = (
  arity: readonly [number, number],
  apply: (items: ReadonlyArray<Value>, args: Args, context: Context) => ReadonlyArray<Value>,
): BuiltInOf<Value> => ({
  arity,
  apply: (args, context) => list(apply(listAt(args, 0, context), args, context), context),
});

/** A position in a list, where `-1` is the last. */
const positionAt = (items: ReadonlyArray<Value>, args: Args, index: number): number => {
  const given = integerAt(args, index);
  const position = given < 0 ? given + items.length : given;
  return position >= 0 && position < items.length ? position : V.fail('No such position');
};

/** A position to cut a list at, moved inside it. */
const cutAt = (items: ReadonlyArray<Value>, args: Args, index: number): number => {
  const given = integerAt(args, index);
  return Math.min(Math.max(given < 0 ? given + items.length : given, 0), items.length);
};

const unique = (items: Iterable<Value>): ReadonlyArray<Value> => [...new Set(items)];

const many = Number.POSITIVE_INFINITY;

// The tables

const functions = (): ReadonlyArray<readonly [string, BuiltInOf<Value>]> => [
  ['numeric-add', arithmetic('+')],
  ['numeric-subtract', arithmetic('-')],
  ['numeric-multiply', arithmetic('*')],
  ['numeric-divide', arithmetic('/')],
  ['numeric-integer-divide', integerDivide],
  // The specification calls it by the first name and links to the second, which its tests use.
  ['numeric-mod', numericMod],
  ['numeric-integer-mod', numericMod],
  [
    'not',
    {
      arity: [1, 1],
      apply: (args, { values }) => values.of(V.bool(textAt(args, 0, xsd.boolean.value) !== 'true')),
    },
  ],
  [
    'compare',
    withoutCollation(
      binary(stringAt, (left, right, context) =>
        integer(Math.sign(V.compareCodepoints(left, right)), context),
      ),
    ),
  ],
  [
    'concat',
    {
      arity: [0, many],
      apply: (args, context) =>
        literal(V.simple(args.map((_, index) => stringOf(args, index)).join('')), context),
    },
  ],
  [
    'string-join',
    {
      arity: [1, many],
      apply: (args, context) => {
        const texts = args.map((_, index) => stringAt(args, index));
        return literal(V.simple(texts.slice(0, -1).join(texts[texts.length - 1])), context);
      },
    },
  ],
  ['substring', stringFunction([2, 3], 'SUBSTR', [1, 2])],
  ['string-length', stringFunction([1, 1], 'STRLEN')],
  ['upper-case', stringFunction([1, 1], 'UCASE')],
  ['lower-case', stringFunction([1, 1], 'LCASE')],
  ['encode-for-uri', stringFunction([1, 1], 'ENCODE_FOR_URI')],
  ['iri-to-uri', textFunction(iriToUri)],
  ['escape-html-uri', textFunction(escapeHtmlUri)],
  ['substring-before', withoutCollation(stringFunction([2, 2], 'STRBEFORE'))],
  ['substring-after', withoutCollation(stringFunction([2, 2], 'STRAFTER'))],
  ['replace', replace],
  ...(['dateTime', 'date'] as const).flatMap(
    (kind): ReadonlyArray<readonly [string, BuiltInOf<Value>]> => [
      [`year-from-${kind}`, ofMoment(kind, (moment) => Temporal.calendar(moment).year)],
      [`month-from-${kind}`, ofMoment(kind, (moment) => Temporal.calendar(moment).month)],
      [`day-from-${kind}`, ofMoment(kind, (moment) => Temporal.calendar(moment).day)],
      [`add-yearMonthDuration-to-${kind}`, shift(kind, 'yearMonthDuration', 1n)],
      [`subtract-yearMonthDuration-from-${kind}`, shift(kind, 'yearMonthDuration', -1n)],
    ],
  ),
  ...(['dateTime', 'time'] as const).flatMap(
    (kind): ReadonlyArray<readonly [string, BuiltInOf<Value>]> => [
      [`hours-from-${kind}`, ofMoment(kind, (moment) => Temporal.clock(moment).hours)],
      [`minutes-from-${kind}`, ofMoment(kind, (moment) => Temporal.clock(moment).minutes)],
      [`seconds-from-${kind}`, ofMoment(kind, (moment) => Temporal.clock(moment).seconds)],
    ],
  ),
  ...(['dateTime', 'date', 'time'] as const).flatMap(
    (kind): ReadonlyArray<readonly [string, BuiltInOf<Value>]> => [
      [`timezone-from-${kind}`, ofMoment(kind, timezone)],
      [`subtract-${kind}s`, between(kind)],
      [`add-dayTimeDuration-to-${kind}`, shift(kind, 'dayTimeDuration', 1n)],
      [`subtract-dayTimeDuration-from-${kind}`, shift(kind, 'dayTimeDuration', -1n)],
    ],
  ),
  ['years-from-duration', ofDuration('yearMonthDuration', ({ months }) => months / 12n)],
  ['months-from-duration', ofDuration('yearMonthDuration', ({ months }) => months % 12n)],
  ['days-from-duration', ofDuration('dayTimeDuration', (value) => secondParts(value).days)],
  ['hours-from-duration', ofDuration('dayTimeDuration', (value) => secondParts(value).hours)],
  ['minutes-from-duration', ofDuration('dayTimeDuration', (value) => secondParts(value).minutes)],
  ['seconds-from-duration', ofDuration('dayTimeDuration', (value) => secondParts(value).seconds)],
  ...(['yearMonthDuration', 'dayTimeDuration'] as const).flatMap(
    (kind): ReadonlyArray<readonly [string, BuiltInOf<Value>]> => [
      [`add-${kind}s`, sumOfDurations(kind, 1n)],
      [`subtract-${kind}s`, sumOfDurations(kind, -1n)],
      [`multiply-${kind}`, scaleDuration(kind, BigDecimal.multiply)],
      [`divide-${kind}`, scaleDuration(kind, Temporal.divide)],
      [`divide-${kind}-by-${kind}`, ratio(kind)],
    ],
  ),
  [
    'PlainLiteral-from-string-lang',
    {
      arity: [2, 2],
      apply: (args, context) => {
        const tagged = Term.literal(stringAt(args, 0), stringAt(args, 1));
        return Xsd.isWellFormed(tagged) ? literal(tagged, context) : V.fail('Invalid language tag');
      },
    },
  ],
  [
    'string-from-PlainLiteral',
    {
      arity: [1, 1],
      apply: (args, context) => literal(V.simple(plainAt(args, 0).value), context),
    },
  ],
  [
    'lang-from-PlainLiteral',
    {
      arity: [1, 1],
      apply: (args, context) => literal(V.simple(plainAt(args, 0).language), context),
    },
  ],
  [
    'PlainLiteral-compare',
    withoutCollation(
      binary(plainAt, (left, right, context) =>
        left.language === right.language
          ? integer(Math.sign(V.compareCodepoints(left.value, right.value)), context)
          : V.fail('Different languages'),
      ),
    ),
  ],
  [
    'PlainLiteral-length',
    {
      arity: [1, 1],
      apply: (args, context) => integer(Array.fromIterable(plainAt(args, 0).value).length, context),
    },
  ],
  ['make-list', { arity: [0, many], apply: list }],
  [
    'count',
    {
      arity: [1, 1],
      apply: (args, context) => integer(listAt(args, 0, context).length, context),
    },
  ],
  [
    'get',
    {
      arity: [2, 2],
      apply: (args, context) => {
        const items = listAt(args, 0, context);
        return items[positionAt(items, args, 1)] ?? V.fail('No such position');
      },
    },
  ],
  [
    'sublist',
    listFunction([2, 3], (items, args) =>
      items.slice(cutAt(items, args, 1), args.length === 2 ? undefined : cutAt(items, args, 2)),
    ),
  ],
  ['append', listFunction([1, many], (items, args) => [...items, ...args.slice(1)])],
  [
    'concatenate',
    {
      arity: [0, many],
      apply: (args, context) =>
        list(
          args.flatMap((_, index) => listAt(args, index, context)),
          context,
        ),
    },
  ],
  [
    'insert-before',
    listFunction([3, 3], (items, args) => {
      const position = positionAt(items, args, 1);
      return [...items.slice(0, position), argument(args, 2), ...items.slice(position)];
    }),
  ],
  [
    'remove',
    listFunction([2, 2], (items, args) => {
      const position = positionAt(items, args, 1);
      return items.filter((_, index) => index !== position);
    }),
  ],
  ['reverse', listFunction([1, 1], (items) => Array.reverse(items))],
  [
    'index-of',
    listFunction([2, 2], (items, args, context) =>
      items.flatMap((item, index) => (item === args[1] ? [integer(index, context)] : [])),
    ),
  ],
  [
    'union',
    {
      arity: [0, many],
      apply: (args, context) =>
        list(unique(args.flatMap((_, index) => listAt(args, index, context))), context),
    },
  ],
  ['distinct-values', listFunction([1, 1], unique)],
  [
    'intersect',
    listFunction([2, 2], (items, args, context) => {
      const others = new Set(listAt(args, 1, context));
      return items.filter((item) => others.has(item));
    }),
  ],
  [
    'except',
    listFunction([2, 2], (items, args, context) => {
      const others = new Set(listAt(args, 1, context));
      return items.filter((item) => !others.has(item));
    }),
  ],
];

/**
 * The six comparisons of a kind of value. `None` is for two values that have
 * no order, as `NaN` has with any number.
 */
const comparisons = <A>(
  name: string,
  at: (args: Args, index: number) => A,
  compare: (left: A, right: A) => Option.Option<number>,
): ReadonlyArray<readonly [string, BuiltInOf<boolean>]> => {
  const test = (holds: (order: number) => boolean) =>
    binary(at, (left, right) => Option.exists(compare(left, right), holds));
  return [
    [`${name}-equal`, test((order) => order === 0)],
    [`${name}-not-equal`, binary(at, (left, right) => !Option.contains(compare(left, right), 0))],
    [`${name}-less-than`, test((order) => order < 0)],
    [`${name}-greater-than`, test((order) => order > 0)],
    [`${name}-less-than-or-equal`, test((order) => order <= 0)],
    [`${name}-greater-than-or-equal`, test((order) => order >= 0)],
  ];
};

const compareMonths = (left: Temporal.Duration, right: Temporal.Duration) =>
  Option.some(Number(left.months > right.months) - Number(left.months < right.months));

const compareSeconds = (left: Temporal.Duration, right: Temporal.Duration) =>
  Option.some(BigDecimal.Order(left.seconds, right.seconds));

const predicates = (): ReadonlyArray<readonly [string, BuiltInOf<boolean>]> => [
  ...guarded().flatMap(({ name, iri }): ReadonlyArray<readonly [string, BuiltInOf<boolean>]> => [
    [`is-literal-${name}`, { arity: [1, 1], apply: (args) => isIn(iri, argument(args, 0)) }],
    [
      `is-literal-not-${name}`,
      {
        arity: [1, 1],
        apply: (args) => isLiteralValue(argument(args, 0)) && !isIn(iri, argument(args, 0)),
      },
    ],
  ]),
  [
    'literal-not-identical',
    binary(
      argument,
      (left, right) => isLiteralValue(left) && isLiteralValue(right) && left !== right,
    ),
  ],
  ...comparisons('numeric', numberAt, (left, right) =>
    Option.liftPredicate(V.compareNum(left, right), (order) => !Number.isNaN(order)),
  ),
  ...comparisons(
    'boolean',
    (args, index) => textAt(args, index, xsd.boolean.value) === 'true',
    (left, right) => Option.some(Number(left) - Number(right)),
  ),
  ...(['dateTime', 'date', 'time'] as const).flatMap((kind) =>
    comparisons(kind, momentAt(kind), Temporal.compare),
  ),
  ...comparisons('yearMonthDuration', durationAt('yearMonthDuration'), compareMonths),
  ...comparisons('dayTimeDuration', durationAt('dayTimeDuration'), compareSeconds),
  [
    'duration-equal',
    binary(durationAt('yearMonthDuration', 'dayTimeDuration'), (left, right) =>
      isSameDuration(left, right),
    ),
  ],
  [
    'duration-not-equal',
    binary(
      durationAt('yearMonthDuration', 'dayTimeDuration'),
      (left, right) => !isSameDuration(left, right),
    ),
  ],
  ['contains', withoutCollation(stringTest([2, 2], 'CONTAINS'))],
  ['starts-with', withoutCollation(stringTest([2, 2], 'STRSTARTS'))],
  ['ends-with', withoutCollation(stringTest([2, 2], 'STRENDS'))],
  ['matches', stringTest([2, 3], 'REGEX')],
  ['XMLLiteral-equal', binary(xmlAt, (left, right) => left === right)],
  ['XMLLiteral-not-equal', binary(xmlAt, (left, right) => left !== right)],
  [
    'matches-language-range',
    {
      arity: [2, 2],
      apply: (args) => matchesLanguageRange(plainAt(args, 0).language, stringAt(args, 1)),
    },
  ],
  [
    'is-list',
    {
      arity: [1, 1],
      apply: (args, { values }) => Option.isSome(values.items(argument(args, 0))),
    },
  ],
];

function xmlAt(args: Args, index: number): string {
  return textAt(args, index, XML_LITERAL);
}

function isSameDuration(left: Temporal.Duration, right: Temporal.Duration): boolean {
  return left.months === right.months && BigDecimal.equals(left.seconds, right.seconds);
}

const functionTable = lazy(
  (): ReadonlyMap<string, BuiltInOf<Value>> =>
    new Map([
      ...functions().map(([name, builtIn]) => [FUNCTION + name, builtIn] as const),
      ...[...datatypes().map(({ iri }) => iri), PLAIN_LITERAL, XML_LITERAL].map(
        (iri) => [iri, cast(iri)] as const,
      ),
    ]),
);

const predicateTable = lazy(
  (): ReadonlyMap<string, BuiltInOf<boolean>> =>
    new Map(predicates().map(([name, builtIn]) => [PREDICATE + name, builtIn])),
);

/** @internal */
export const functionOf = (iri: string): Option.Option<BuiltInOf<Value>> =>
  Option.fromUndefinedOr(functionTable().get(iri));

/** @internal */
export const predicateOf = (iri: string): Option.Option<BuiltInOf<boolean>> =>
  Option.fromUndefinedOr(predicateTable().get(iri));

/** @internal */
export const IRI_STRING = `${PREDICATE}iri-string`;
/** @internal */
export const LIST_CONTAINS = `${PREDICATE}list-contains`;
/** @internal */
export const MAKE_LIST = `${FUNCTION}make-list`;

/**
 * The IRI a string spells.
 *
 * @internal
 */
export const iriOfString: BuiltInOf<Value> = {
  arity: [1, 1],
  apply: (args, { values }) => {
    const text = stringAt(args, 0);
    return Iri.isAbsolute(text) && Iri.isValid(text)
      ? values.of(Term.namedNode(text))
      : V.fail('Not an IRI');
  },
};

/**
 * How an IRI is spelled.
 *
 * @internal
 */
export const stringOfIri: BuiltInOf<Value> = {
  arity: [1, 1],
  apply: (args, context) => {
    const value = argument(args, 0);
    return Predicate.isTagged(value, 'Term') && Term.isNamedNode(value.term)
      ? literal(V.simple(value.term.value), context)
      : V.fail('Not an IRI');
  },
};

/**
 * Effect `Schema`s that decode RDF terms to JavaScript values and encode them
 * back: typed access to the objects of a `Dataset`, SPARQL solutions, SHACL
 * or ShEx results and XMP properties.
 *
 * ```ts
 * const Person = Schema.Struct({
 *   name: TermCodec.string,
 *   age: Schema.optional(TermCodec.integer),
 *   homepage: Schema.optional(TermCodec.iri),
 * })
 * // QueryBuilder.decode(query, Person) : Stream<{ name: string; age?: number; … }>
 * ```
 *
 * Each schema's encoded side is a `Term.GroundTerm`, its decoded side a JS
 * value. Decoding fails (with a schema issue) when the term has the wrong
 * kind or datatype. Because `Term.GroundTermSchema` has a JSON codec,
 * `Schema.toCodecJson` of a struct of these codecs encodes to JSON terms.
 *
 * This module moved here from `@thomasfosterau/effect-rdf/sparql/TermSchema`,
 * which re-exports it.
 *
 * @since 0.1.0
 */
import * as BigDecimal from 'effect/BigDecimal';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as SchemaIssue from 'effect/SchemaIssue';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import * as Term from './Term.ts';
import * as Xsd from './Xsd.ts';
import * as Predicate from 'effect/Predicate';

const XSD = 'http://www.w3.org/2001/XMLSchema#';

/**
 * A schema decoding a term to a JS value of type `A`.
 *
 * @since 0.1.0
 * @category models
 */
export type TermCodec<A> = Schema.Codec<A, Term.GroundTerm>;

/**
 * Builds a term codec from a (fallible) decoder and an encoder.
 *
 * @since 0.1.0
 * @category constructors
 */
export const make = <A>(
  target: Schema.Codec<A>,
  options: {
    readonly expected: string;
    readonly decode: (term: Term.GroundTerm) => Option.Option<A>;
    readonly encode: (value: A) => Term.GroundTerm;
  },
): TermCodec<A> =>
  Term.GroundTermSchema.pipe(
    Schema.decodeTo(
      target,
      SchemaTransformation.transformEffect({
        decode: (term: Term.GroundTerm) =>
          Effect.fromOption(
            options.decode(term),
            () =>
              new SchemaIssue.InvalidValue(
                { message: `Expected ${options.expected}, got ${term.toString()}` },
                term,
              ),
          ),
        encode: (value: A) => Effect.succeed(options.encode(value)),
      }),
    ),
  );

const numericValue = (groundTerm: Term.GroundTerm): Option.Option<number> => {
  if (!Term.isLiteral(groundTerm) || !Xsd.isNumericDatatype(groundTerm.datatype.value))
    return Option.none();
  if (!Xsd.isValidLexical(groundTerm.datatype.value, groundTerm.value)) return Option.none();
  const innerValue = Xsd.toValue(groundTerm);
  return Match.value(innerValue).pipe(
    Match.tag('Integer', (item) => Option.some(Number(item.value))),
    Match.tag('Decimal', (data) => Option.some(BigDecimal.toNumberUnsafe(data.value))),
    Match.tag('Float', 'Double', (field) => Option.some(field.value)),
    Match.orElse(() => Option.none()),
  );
};

/**
 * Any RDF term (identity).
 *
 * @since 0.1.0
 * @category schemas
 */
export const term: TermCodec<Term.GroundTerm> = Term.GroundTermSchema;

/**
 * An IRI, decoded to a `NamedNode`.
 *
 * @since 0.1.0
 * @category schemas
 */
export const namedNode: TermCodec<Term.NamedNode> = make(Term.NamedNodeSchema, {
  expected: 'an IRI',
  decode: (groundTerm) => (Term.isNamedNode(groundTerm) ? Option.some(groundTerm) : Option.none()),
  encode: (node) => node,
});

/**
 * An IRI, decoded to its string.
 *
 * @since 0.1.0
 * @category schemas
 */
export const iri: TermCodec<string> = make(Schema.String, {
  expected: 'an IRI',
  decode: (groundTerm) =>
    Term.isNamedNode(groundTerm) ? Option.some(groundTerm.value) : Option.none(),
  encode: (text) => Term.namedNode(text),
});

/**
 * A blank node or IRI (a resource), decoded to the term.
 *
 * @since 0.1.0
 * @category schemas
 */
export const resource: TermCodec<Term.Resource> = make(
  Schema.declare((input): input is Term.Resource => Term.isResource(input)),
  {
    expected: 'an IRI or blank node',
    decode: (groundTerm) => (Term.isResource(groundTerm) ? Option.some(groundTerm) : Option.none()),
    encode: (result) => result,
  },
);

/**
 * Any literal, decoded to the `Literal` term.
 *
 * @since 0.1.0
 * @category schemas
 */
export const literal: TermCodec<Term.Literal> = make(Term.LiteralSchema, {
  expected: 'a literal',
  decode: (groundTerm) => (Term.isLiteral(groundTerm) ? Option.some(groundTerm) : Option.none()),
  encode: (item) => item,
});

/**
 * A string literal (simple, `xsd:string` or language-tagged), decoded to its
 * lexical form. Encodes to `xsd:string`.
 *
 * @since 0.1.0
 * @category schemas
 */
export const string: TermCodec<string> = make(Schema.String, {
  expected: 'a string literal',
  decode: (groundTerm) =>
    Term.isLiteral(groundTerm) &&
    (groundTerm.language !== '' || groundTerm.datatype.value === Term.XSD_STRING)
      ? Option.some(groundTerm.value)
      : Option.none(),
  encode: (text) => Term.literal(text),
});

/**
 * The lexical form of any literal, or the string of an IRI.
 *
 * @since 0.1.0
 * @category schemas
 */
export const lexical: TermCodec<string> = make(Schema.String, {
  expected: 'a literal or IRI',
  decode: (groundTerm) =>
    Term.isLiteral(groundTerm) || Term.isNamedNode(groundTerm)
      ? Option.some(groundTerm.value)
      : Option.none(),
  encode: (text) => Term.literal(text),
});

/**
 * A language-tagged string, decoded to `{ value, language, direction? }`.
 *
 * @since 0.1.0
 * @category schemas
 */
export const langString: TermCodec<{
  readonly value: string;
  readonly language: string;
  readonly direction?: Term.Direction;
}> = make(
  Schema.Struct({
    value: Schema.String,
    language: Schema.String,
    direction: Schema.optionalKey(Schema.Literals(['ltr', 'rtl'])),
  }),
  {
    expected: 'a language-tagged string',
    decode: (groundTerm) =>
      Term.isLiteral(groundTerm) && groundTerm.language !== ''
        ? Option.some(
            Option.isSome(groundTerm.direction)
              ? {
                  value: groundTerm.value,
                  language: groundTerm.language,
                  direction: groundTerm.direction.value,
                }
              : { value: groundTerm.value, language: groundTerm.language },
          )
        : Option.none(),
    encode: (innerValue) =>
      Term.literal(
        innerValue.value,
        innerValue.direction === undefined
          ? { language: innerValue.language }
          : { language: innerValue.language, direction: innerValue.direction },
      ),
  },
);

/**
 * Any numeric literal, decoded to a JS number. Encodes to `xsd:double`
 * (or `xsd:integer` for integral values).
 *
 * @since 0.1.0
 * @category schemas
 */
export const number: TermCodec<number> = make(Schema.Number, {
  expected: 'a numeric literal',
  decode: (groundTerm) => numericValue(groundTerm),
  encode: (count) => (Number.isInteger(count) ? Xsd.integer(count) : Xsd.double(count)),
});

/**
 * An integer literal (`xsd:integer` and derived types), decoded to a JS
 * number.
 *
 * @since 0.1.0
 * @category schemas
 */
export const integer: TermCodec<number> = make(Schema.Finite, {
  expected: 'an integer literal',
  decode: (groundTerm) =>
    Term.isLiteral(groundTerm) && Xsd.isIntegerDatatype(groundTerm.datatype.value)
      ? numericValue(groundTerm)
      : Option.none(),
  encode: (count) => Xsd.integer(count),
});

/**
 * An integer literal decoded to a `bigint` (no precision loss).
 *
 * @since 0.1.0
 * @category schemas
 */
export const bigint: TermCodec<bigint> = make(Schema.BigInt, {
  expected: 'an integer literal',
  decode: (groundTerm) =>
    Term.isLiteral(groundTerm) &&
    Xsd.isIntegerDatatype(groundTerm.datatype.value) &&
    Xsd.isValidLexical(groundTerm.datatype.value, groundTerm.value)
      ? Option.some(BigInt(groundTerm.value))
      : Option.none(),
  encode: (count) => Xsd.integer(count),
});

/**
 * A decimal (or integer) literal decoded to a `BigDecimal`.
 *
 * @since 0.1.0
 * @category schemas
 */
export const decimal: TermCodec<BigDecimal.BigDecimal> = make(
  Schema.declare((input): input is BigDecimal.BigDecimal => BigDecimal.isBigDecimal(input)),
  {
    expected: 'a decimal literal',
    decode: (groundTerm) => {
      if (!Term.isLiteral(groundTerm)) return Option.none();
      const innerValue = Xsd.toValue(groundTerm);
      return Predicate.isTagged(innerValue, 'Decimal')
        ? Option.some(innerValue.value)
        : Predicate.isTagged(innerValue, 'Integer')
          ? Option.some(BigDecimal.fromBigInt(innerValue.value))
          : Option.none();
    },
    encode: (bigDecimal) => Xsd.decimal(bigDecimal),
  },
);

/**
 * An `xsd:boolean` literal.
 *
 * @since 0.1.0
 * @category schemas
 */
export const boolean: TermCodec<boolean> = make(Schema.Boolean, {
  expected: 'a boolean literal',
  decode: (groundTerm) => {
    if (!Term.isLiteral(groundTerm) || groundTerm.datatype.value !== `${XSD}boolean`)
      return Option.none();
    const innerValue = Xsd.toValue(groundTerm);
    return Predicate.isTagged(innerValue, 'Boolean')
      ? Option.some(innerValue.value)
      : Option.none();
  },
  encode: (flag) => Xsd.boolean(flag),
});

/**
 * An `xsd:dateTime` or `xsd:date` literal decoded to a `Date`.
 *
 * @since 0.1.0
 * @category schemas
 */
export const date: TermCodec<Date> = make(Schema.Date, {
  expected: 'an xsd:dateTime or xsd:date literal',
  decode: (groundTerm) => {
    if (!Term.isLiteral(groundTerm)) return Option.none();
    const innerValue = Xsd.toValue(groundTerm);
    // An instant outside the range of `Date` does not decode.
    return Predicate.isTagged(innerValue, 'DateTime') &&
      (innerValue.kind === 'dateTime' || innerValue.kind === 'date')
      ? Option.map(DateTime.make(innerValue.epochMillis), DateTime.toDateUtc)
      : Option.none();
  },
  encode: (data) => Xsd.dateTime(data),
});

/**
 * A literal decoded to its natural JS value (see `Xsd.toJs`): strings,
 * numbers, bigints, booleans and dates.
 *
 * @since 0.1.0
 * @category schemas
 */
export const value: TermCodec<string | number | bigint | boolean | Date> = make(
  Schema.Union([Schema.String, Schema.Number, Schema.BigInt, Schema.Boolean, Schema.Date]),
  {
    expected: 'a literal with a known datatype',
    decode: (groundTerm) => {
      if (!Term.isLiteral(groundTerm)) return Option.none();
      return Xsd.toJs(groundTerm);
    },
    encode: (innerValue) => Xsd.fromJs(innerValue),
  },
);

/**
 * A literal with a specific datatype, decoded to its lexical form.
 *
 * @since 0.1.0
 * @category schemas
 */
export const typed = (datatype: string | Term.NamedNode): TermCodec<string> => {
  const datatypeIri = Predicate.isString(datatype) ? datatype : datatype.value;
  return make(Schema.String, {
    expected: `a literal of type <${datatypeIri}>`,
    decode: (groundTerm) =>
      Term.isLiteral(groundTerm) && groundTerm.datatype.value === datatypeIri
        ? Option.some(groundTerm.value)
        : Option.none(),
    encode: (text) => Term.literal(text, Term.namedNode(datatypeIri)),
  });
};

// The literal a ground term is, if it is one. Built once: every new codec's decoder calls it.
const literalOf: (t: Term.GroundTerm) => Option.Option<Term.Literal> =
  Match.type<Term.GroundTerm>().pipe(
    Match.tag('Literal', (item) => Option.some(item)),
    Match.orElse(() => Option.none()),
  );

const withDatatype = (
  groundTerm: Term.GroundTerm,
  datatypes: ReadonlyArray<string>,
): Option.Option<Term.Literal> =>
  Option.filter(literalOf(groundTerm), (candidate) => datatypes.includes(candidate.datatype.value));

/**
 * An `xsd:dateTime` or `xsd:dateTimeStamp` literal decoded to an Effect
 * `DateTime`: a `DateTime.Zoned` with a fixed offset when the lexical form
 * has a `±hh:mm` offset, otherwise (`Z`, or no timezone, read as UTC) a
 * `DateTime.Utc`. Encodes to `xsd:dateTime`, keeping a zoned value's offset.
 *
 * @since 0.1.0
 * @category schemas
 */
export const dateTime: TermCodec<DateTime.DateTime> = make(
  Schema.Union([Schema.DateTimeUtc, Schema.DateTimeZoned]),
  {
    expected: 'an xsd:dateTime literal',
    decode: (groundTerm) =>
      Option.flatMap(
        withDatatype(groundTerm, [`${XSD}dateTime`, `${XSD}dateTimeStamp`]),
        (item) => {
          if (!Xsd.isValidLexical(item.datatype.value, item.value)) return Option.none();
          return Match.value(Xsd.toValue(item)).pipe(
            Match.tag('DateTime', (innerDateTime) => {
              // An instant outside the range of `DateTime` does not decode.
              const utc = DateTime.make(innerDateTime.epochMillis);
              const offset = innerDateTime.timezone;
              return Option.isSome(offset) && /[+-]\d\d:\d\d$/.test(item.value)
                ? Option.flatMap(utc, (instant) =>
                    DateTime.makeZoned(instant, {
                      timeZone: DateTime.zoneMakeOffset(offset.value * 60_000),
                    }),
                  )
                : utc;
            }),
            Match.orElse(() => Option.none()),
          );
        },
      ),
    encode: (data) =>
      Term.literal(
        DateTime.isZoned(data) ? DateTime.formatIsoOffset(data) : DateTime.formatIso(data),
        Term.namedNode(`${XSD}dateTime`),
      ),
  },
);

const floatingCodec = (local: 'double' | 'float') =>
  make(Schema.Number, {
    expected: `an xsd:${local} literal`,
    decode: (groundTerm) =>
      Option.flatMap(withDatatype(groundTerm, [`${XSD}${local}`]), (item) =>
        Xsd.isValidLexical(item.datatype.value, item.value) ? numericValue(item) : Option.none(),
      ),
    encode: (count) => (local === 'double' ? Xsd.double(count) : Xsd.float(count)),
  });

/**
 * An `xsd:double` literal, decoded to a JS number and encoded back to
 * `xsd:double` (unlike `number`, which accepts any numeric datatype and
 * encodes integral values as `xsd:integer`).
 *
 * @since 0.1.0
 * @category schemas
 */
export const double: TermCodec<number> = floatingCodec('double');

/**
 * An `xsd:float` literal, decoded to a JS number and encoded back to
 * `xsd:float`.
 *
 * @since 0.1.0
 * @category schemas
 */
export const float: TermCodec<number> = floatingCodec('float');

/**
 * The value `localized` decodes to: a string with an optional language tag
 * and base direction.
 *
 * @since 0.1.0
 * @category models
 */
export interface LocalizedString {
  readonly value: string;
  readonly language?: string;
  readonly direction?: Term.Direction;
}

/**
 * A string literal with an optional language tag and base direction: a
 * simple or `xsd:string` literal decodes to `{ value }`, a (directional)
 * language-tagged string to `{ value, language, direction? }`. Encodes back
 * to the same kind of literal.
 *
 * @since 0.1.0
 * @category schemas
 */
export const localized: TermCodec<LocalizedString> = make<LocalizedString>(
  Schema.Struct({
    value: Schema.String,
    language: Schema.optionalKey(Schema.String),
    direction: Schema.optionalKey(Schema.Literals(['ltr', 'rtl'])),
  }),
  {
    expected: 'a string or language-tagged string literal',
    decode: (groundTerm) =>
      Option.flatMap(literalOf(groundTerm), (item) => {
        if (item.language === '') {
          return item.datatype.value === Term.XSD_STRING
            ? Option.some({ value: item.value })
            : Option.none();
        }
        return Option.some(
          Option.isSome(item.direction)
            ? { value: item.value, language: item.language, direction: item.direction.value }
            : { value: item.value, language: item.language },
        );
      }),
    encode: (localizedString) =>
      localizedString.language === undefined || localizedString.language === ''
        ? Term.literal(localizedString.value)
        : Term.literal(
            localizedString.value,
            localizedString.direction === undefined
              ? { language: localizedString.language }
              : { language: localizedString.language, direction: localizedString.direction },
          ),
  },
);

/**
 * A literal whose datatype is any of `datatypes`, decoded to its lexical
 * form and datatype IRI (so encoding restores the same literal). Use it
 * where a property's range admits several datatypes, e.g. `xsd:date` or
 * `xsd:gYear`.
 *
 * @since 0.1.0
 * @category schemas
 */
export const typedOneOf = (
  datatypes: ReadonlyArray<string | Term.NamedNode>,
): TermCodec<{ readonly value: string; readonly datatype: string }> => {
  const iris = datatypes.map((datatype) =>
    Predicate.isString(datatype) ? datatype : datatype.value,
  );
  return make(Schema.Struct({ value: Schema.String, datatype: Schema.Literals(iris) }), {
    expected: `a literal of type ${iris.map((dt) => `<${dt}>`).join(' or ')}`,
    decode: (groundTerm) =>
      Option.map(withDatatype(groundTerm, iris), (item) => ({
        value: item.value,
        datatype: item.datatype.value,
      })),
    encode: (innerValue) => Term.literal(innerValue.value, Term.namedNode(innerValue.datatype)),
  });
};

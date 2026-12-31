/**
 * The RDF encoding of an effect-domain ontology: each instance as one subject,
 * typed with its instance type and the published classes its type corresponds
 * to, its declared fields as properties, its relationships as IRIs and its
 * open statements re-emitted as they were imported.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaAST from 'effect/SchemaAST';
import * as Correspondence from '@thomasfosterau/effect-domain/Correspondence';
import * as FieldRole from '@thomasfosterau/effect-domain/FieldRole';
import * as Locale from '@thomasfosterau/effect-domain/Locale';
import type * as Ontology from '@thomasfosterau/effect-domain/Ontology';
import * as OpenStatement from '@thomasfosterau/effect-domain/OpenStatement';
import * as Relationship from '@thomasfosterau/effect-domain/Relationship';
import type * as Type from '@thomasfosterau/effect-domain/Type';
import * as Dataset from '@thomasfosterau/effect-rdf/Dataset';
import * as Resource from '@thomasfosterau/effect-rdf/Resource';
import * as Term from '@thomasfosterau/effect-rdf/Term';
import { rdf, xsd } from '@thomasfosterau/effect-rdf/Vocab';

/**
 * Where an encoding puts the app's own terms.
 *
 * @since 0.1.0
 * @category models
 */
export interface Options {
  /**
   * The namespace of the app's types and fields: the type `Person` is
   * `<vocabulary>Person`, and a field with no `Resource.property` annotation
   * named `name` is `<vocabulary>name`.
   */
  readonly vocabulary: string;
  /**
   * The namespace of instances: the instance with id `x` is `<base>x`, its id
   * percent-encoded. Relationship targets are named the same way.
   */
  readonly base: string;
  /**
   * The locale an imported instance's declared fields are read in, when it
   * has values in that locale. Otherwise they are read in the first of its
   * locales, in tag order, with a value for every required translatable
   * field.
   */
  readonly baseLocale?: string;
}

/**
 * An instance as it leaves the server: its sensitive fields left out
 * (ADR-0013); distributes over a union of types.
 *
 * @since 0.1.0
 * @category models
 */
export type Exposed<T extends Type.Any> = T extends Type.Any
  ? {
      readonly type: T['name'];
      readonly fields: Schema.Struct.Type<FieldRole.ExposedFields<T['fields']>>;
      readonly statements: OpenStatement.Statements;
      /** Its locales, when it has language-tagged values (`Locale`). */
      readonly localisation?: Locale.Localisation;
    }
  : never;

/**
 * One instance read back from RDF, with the id its subject IRI names.
 *
 * @since 0.1.0
 * @category models
 */
export interface Decoded<T extends Type.Any> {
  readonly id: string;
  readonly instance: Exposed<T>;
}

/**
 * A dataset read as instances by {@link RdfEncoding.importAll}, with every
 * quad none of them holds.
 *
 * @since 0.1.0
 * @category models
 */
export interface Imported<T extends Type.Any> {
  readonly instances: ReadonlyArray<Decoded<T>>;
  /**
   * The quads no instance holds: those of subjects with no type of the
   * ontology, those in a named graph, and values an open statement cannot
   * hold (blank nodes, triple terms and directional strings). Encoding the
   * instances and adding `rest` gives back every quad of the dataset.
   */
  readonly rest: Dataset.Dataset;
}

/**
 * An instance that cannot be written as RDF, or a subject that is not an
 * instance of the ontology: no type of it, two unrelated ones, a field
 * whose values do not decode, or a relationship target outside `base`.
 *
 * @since 0.1.0
 * @category errors
 */
export class RdfEncodingError extends Schema.TaggedError<
  RdfEncodingError,
  { readonly brand: unique symbol }
>()('RdfEncodingError', {
  subject: Schema.String,
  message: Schema.String,
}) {}

/**
 * An ontology's RDF encoding. Build one with {@link make}.
 *
 * @since 0.1.0
 * @category models
 */
export interface RdfEncoding<Types extends Type.Any> {
  readonly ontology: Ontology.Ontology<Types>;
  /** The namespaces it was made with. */
  readonly options: Options;
  /** The class IRI of `type` in the app's vocabulary. */
  readonly classOf: (type: Types) => Term.NamedNode;
  /** The subject IRI of the instance with `id`. */
  readonly subject: (id: string) => Term.NamedNode;
  /** The id a subject IRI names, or none for a subject outside `base`. */
  readonly idOf: (subject: Term.Term) => Option.Option<string>;
  /** The predicate an instance of `type` uses for `field`. */
  readonly predicateOf: (type: Types, field: string) => Option.Option<Term.NamedNode>;
  /**
   * The quads of one instance: an `rdf:type` for its instance type and its
   * supertypes, and for each published class they are equivalent to or
   * narrower than (never a close one); a quad per field value but the
   * sensitive fields; and its open statements. Once it has a locale, each
   * translatable plain-text field is a literal tagged with the base locale,
   * plus one tagged with each facet's locale that holds it (their revisions
   * and lineage are not written). Fails for a translated value that is not
   * plain text, which RDF can write only as a language-tagged string.
   */
  readonly encode: (
    id: string,
    instance: Type.Instance<Types>,
  ) => Effect.Effect<ReadonlyArray<Term.Quad>, RdfEncodingError>;
  /**
   * The instance `subject` names in the default graph of `dataset`. Its
   * instance type is the most specific type of the ontology it has as
   * `rdf:type`, by the type's own class or a published class the type is
   * equivalent to. A field holds the values it would write back as the same
   * quad; every other quad of the subject but the classes {@link encode}
   * writes is an open statement, so an imported value of another datatype,
   * language or lexical form is kept as it came. Blank-node, triple-term and
   * directional values are skipped: {@link importAll} returns them.
   *
   * When its translatable plain-text fields have only language-tagged values,
   * those make its localisation: the base locale is `Options.baseLocale` when
   * it has values in it, else the first locale in tag order with every
   * required one, and each other locale is a facet at revision 0 with no
   * lineage. An untagged value keeps the field as declared, and its tagged
   * values decode as open statements.
   */
  readonly decode: (
    dataset: Dataset.Dataset,
    subject: Term.Subject,
  ) => Effect.Effect<Decoded<Types>, RdfEncodingError>;
  /** Every instance in `dataset` typed with a class of the ontology, in subject order. */
  readonly decodeAll: (
    dataset: Dataset.Dataset,
  ) => Effect.Effect<ReadonlyArray<Decoded<Types>>, RdfEncodingError>;
  /**
   * Every instance in `dataset`, as {@link decodeAll} reads them, and the
   * quads none of them holds, so an import loses no triple.
   */
  readonly importAll: (
    dataset: Dataset.Dataset,
  ) => Effect.Effect<Imported<Types>, RdfEncodingError>;
}

/** A value of a locale's facet, decoded by its field's schema. */
type FacetValue = Locale.Facet['fields'][string];

/** How one exposed field of a type is written. */
interface Field {
  readonly name: string;
  readonly predicate: Term.NamedNode;
  /** Its encoded value is an array, written as one quad per element. */
  readonly many: boolean;
  /** Its values are instance ids, written as subject IRIs. */
  readonly relationship: boolean;
  /** Its key may be absent. */
  readonly optional: boolean;
  /** It is translatable (`FieldRole.translatable`). */
  readonly translatable: boolean;
  /**
   * A translatable, single-valued plain field whose JSON form is a string:
   * each locale's value is a literal tagged with that locale.
   */
  readonly localised: boolean;
  /** Its value to its JSON form and back, for a locale's facet. */
  readonly encodeValue: (value: FacetValue) => Effect.Effect<Schema.Json, Schema.SchemaError>;
  readonly decodeValue: (json: Schema.Json) => Effect.Effect<FacetValue, Schema.SchemaError>;
}

/** A type's exposed fields in their canonical JSON form (`Schema.toCodecJson`). */
type Encoded = Record.ReadonlyRecord<string, Schema.Json>;

/** How every instance of one type is written. */
interface Plan {
  readonly type: Type.Any;
  /** Its exposed fields to their encoded values. */
  readonly encode: (fields: FieldRole.Values) => Effect.Effect<Encoded, Schema.SchemaError>;
  /** Encoded values back to its exposed fields. */
  readonly decode: (encoded: Encoded) => Effect.Effect<FieldRole.Values, Schema.SchemaError>;
  readonly fields: ReadonlyArray<Field>;
  /** Its instance type and the published classes `rdf:type` carries for it. */
  readonly classes: ReadonlyArray<Term.NamedNode>;
}

const isArrays = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isUnion(ast) ? Array.some(ast.types, SchemaAST.isArrays) : SchemaAST.isArrays(ast);

/** The names of the fields whose JSON form is an array, among those `json` encodes. */
const arrayValued = (json: SchemaAST.AST): ReadonlyArray<string> => {
  const encoded = SchemaAST.toEncoded(json);
  return SchemaAST.isObjects(encoded)
    ? Array.filterMap(encoded.propertySignatures, (signature) =>
        Predicate.isString(signature.name) && isArrays(signature.type)
          ? Result.succeed(signature.name)
          : Result.failVoid,
      )
    : [];
};

/** The names of the fields whose JSON form is a string, among those `json` encodes. */
const stringValued = (json: SchemaAST.AST): ReadonlyArray<string> => {
  const encoded = SchemaAST.toEncoded(json);
  return SchemaAST.isObjects(encoded)
    ? Array.filterMap(encoded.propertySignatures, (signature) =>
        Predicate.isString(signature.name) && SchemaAST.isString(signature.type)
          ? Result.succeed(signature.name)
          : Result.failVoid,
      )
    : [];
};

const propertyOf = (schema: Schema.Constraint): Option.Option<Term.NamedNode> =>
  Option.flatMap(
    Option.fromUndefinedOr(Schema.resolveAnnotations(schema)?.[Resource.PropertyKey]),
    (property) =>
      Predicate.hasProperty(property, 'predicate') && Term.isNamedNode(property.predicate)
        ? Option.some(property.predicate)
        : Option.none(),
  );

const JsonValue = Schema.fromJsonString(Schema.Json);
const decodeJson = Schema.decodeUnknownEffect(JsonValue);
const encodeJson = Schema.encodeUnknownEffect(JsonValue);

const integerTypes = Array.map(
  [
    xsd.integer,
    xsd.int,
    xsd.long,
    xsd.short,
    xsd.byte,
    xsd.nonNegativeInteger,
    xsd.positiveInteger,
    xsd.negativeInteger,
    xsd.nonPositiveInteger,
    xsd.unsignedLong,
    xsd.unsignedInt,
    xsd.unsignedShort,
    xsd.unsignedByte,
  ],
  (node) => node.value,
);
const numericTypes = [...integerTypes, xsd.decimal.value, xsd.double.value, xsd.float.value];

/** One JSON value of a plain field as a literal: `rdf:JSON` for anything not a string, number or boolean. */
const toLiteral = (value: Schema.Json): Effect.Effect<Term.Literal, Schema.SchemaError> => {
  if (Predicate.isString(value)) return Effect.succeed(Term.literal(value));
  if (Predicate.isBoolean(value)) return Effect.succeed(Term.literal(String(value), xsd.boolean));
  if (Predicate.isNumber(value)) {
    return Effect.succeed(
      Number.isSafeInteger(value)
        ? Term.literal(String(value), xsd.integer)
        : Term.literal(String(value), xsd.double),
    );
  }
  return Effect.map(encodeJson(value), (json) => Term.literal(json, rdf.JSON));
};

/** The JSON value one object of a plain field stands for. */
const fromObject = (term: Term.Object): Effect.Effect<Schema.Json, Schema.SchemaError> => {
  if (!Term.isLiteral(term))
    return Effect.succeed(Term.isNamedNode(term) ? term.value : term.toString());
  const datatype = term.datatype.value;
  if (datatype === xsd.boolean.value)
    return Effect.succeed(term.value === 'true' || term.value === '1');
  if (Array.contains(numericTypes, datatype)) return Effect.succeed(Number(term.value));
  if (datatype === rdf.JSON.value) return decodeJson(term.value);
  return Effect.succeed(term.value);
};

const failure = (at: Term.Term, message: string) =>
  new RdfEncodingError({ subject: at.toString(), message });

const isReference = Schema.is(OpenStatement.Reference);

const isJsonArray = (value: Schema.Json): value is Schema.JsonArray => Array.isArray(value);

const statementObject = ({ value }: OpenStatement.OpenStatement): Term.Object =>
  isReference(value)
    ? Term.namedNode(value.iri)
    : Option.match(value.language, {
        onSome: (language) => Term.literal(value.lexical, language),
        onNone: () =>
          Option.match(value.datatype, {
            onSome: (datatype) => Term.literal(value.lexical, Term.namedNode(datatype)),
            onNone: () => Term.literal(value.lexical),
          }),
      });

const statementOf = (quad: Term.Quad): Option.Option<OpenStatement.OpenStatement> => {
  const object = quad.object;
  if (Term.isNamedNode(object)) {
    return Option.some(
      OpenStatement.make(quad.predicate.value, OpenStatement.reference(object.value)),
    );
  }
  if (!Term.isLiteral(object) || Option.isSome(object.direction)) return Option.none();
  const options =
    object.language !== ''
      ? { language: object.language }
      : object.datatype.value === Term.XSD_STRING
        ? {}
        : { datatype: object.datatype.value };
  return Option.some(
    OpenStatement.make(quad.predicate.value, OpenStatement.literal(object.value, options)),
  );
};

/** A literal's locale, when it is language-tagged with a well-formed tag and has no direction. */
const taggedValue = (
  object: Term.Object,
): Result.Result<readonly [Locale.Tag, Term.Literal], void> => {
  if (!Term.isLiteral(object) || object.language === '' || Option.isSome(object.direction)) {
    return Result.failVoid;
  }
  return Option.match(Locale.parse(object.language), {
    onNone: () => Result.failVoid,
    onSome: (tag) => Result.succeed([tag, object] as const),
  });
};

/** A quad per translatable value of each facet but the base, tagged with its locale. */
const facetQuads = (
  node: Term.NamedNode,
  found: Plan,
  localisation: Locale.Localisation,
): Effect.Effect<ReadonlyArray<Term.Quad>, RdfEncodingError> =>
  Effect.map(
    Effect.forEach(
      Record.toEntries(localisation.facets),
      ([tag, facet]) =>
        Effect.forEach(
          Array.filter(found.fields, (field) => field.translatable),
          (field) =>
            Option.match(Record.get(facet.fields, field.name), {
              onNone: () => Effect.succeedNone,
              onSome: (value) =>
                field.encodeValue(value).pipe(
                  Effect.mapError((error) => failure(node, error.message)),
                  Effect.flatMap((json) =>
                    field.localised && Predicate.isString(json)
                      ? Effect.succeedSome(
                          Term.quad(node, field.predicate, Term.literal(json, tag)),
                        )
                      : Effect.fail(
                          failure(
                            node,
                            `${field.name} in ${tag} is not plain text, which RDF writes only as a language-tagged string`,
                          ),
                        ),
                  ),
                ),
            }),
          { concurrency: 1 },
        ),
      { concurrency: 1 },
    ),
    (quads) => Array.getSomes(Array.flatten(quads)),
  );

/** One field of a subject as `fieldOf` reads it. */
interface FieldRead {
  readonly field: Field;
  readonly quads: ReadonlyArray<Term.Quad>;
  readonly tagged: ReadonlyArray<{
    readonly tag: Locale.Tag;
    readonly value: string;
    readonly quad: Term.Quad;
  }>;
}

/** Why a required single-valued field holds none of its objects, the first of them `object`. */
const unheld = (field: Field, node: Term.Subject, object: Term.Object) =>
  failure(
    node,
    field.relationship
      ? `${field.name} targets ${object.toString()}, which is not under the base`
      : `${field.name} has ${object.toString()}, which it would write as another term`,
  );

/**
 * The RDF encoding of `ontology`. A field's predicate is its
 * `Resource.property` annotation (an entity field may carry one like a
 * `dbColumn` annotation, for its predicate alone), or `<vocabulary><field>`.
 * A plain field's encoded value is written as a literal: a string as
 * `xsd:string`, a safe integer as `xsd:integer`, another number as
 * `xsd:double`, a boolean as `xsd:boolean`, and anything else as `rdf:JSON`.
 * An array-valued field is one quad per element; the order of its elements is
 * not kept, so it decodes in term order.
 *
 * @example
 * ```ts
 * import { Correspondence, Ontology, Type } from '@thomasfosterau/effect-domain'
 * import { RdfEncoding } from '@thomasfosterau/effect-rdf-domain'
 * import * as Effect from 'effect/Effect'
 * import * as Schema from 'effect/Schema'
 *
 * const Event = Type.make('Event', {
 *   fields: { name: Schema.String },
 *   correspondences: [Correspondence.equivalent('https://schema.org/Event')],
 * })
 * const encoding = RdfEncoding.make(Ontology.make([Event]), {
 *   vocabulary: 'https://example.org/ns#',
 *   base: 'https://example.org/id/',
 * })
 * const quads = Effect.runSync(encoding.encode('e1', Type.of(Event, { name: 'Launch' })))
 * // <https://example.org/id/e1> a ns:Event, schema:Event ; ns:name "Launch" .
 * ```
 *
 * @since 0.1.0
 * @category constructors
 */
export const make = <Types extends Type.Any>(
  ontology: Ontology.Ontology<Types>,
  options: Options,
): RdfEncoding<Types> => {
  const className = (name: string): Term.NamedNode =>
    Term.namedNode(`${options.vocabulary}${name}`);
  const classOf = (type: Type.Any): Term.NamedNode => className(type.name);
  const subject = (id: string): Term.NamedNode =>
    Term.namedNode(`${options.base}${encodeURIComponent(id)}`);
  const idOf = (term: Term.Term): Option.Option<string> =>
    Term.isNamedNode(term) && term.value.startsWith(options.base)
      ? Option.liftThrowable(decodeURIComponent)(term.value.slice(options.base.length))
      : Option.none();

  const planOf = (type: Type.Any): Plan => {
    const exposed: Schema.Struct.Fields = FieldRole.exposedFields(type);
    const json = Schema.toCodecJson(Schema.Struct(exposed));
    const many = arrayValued(json.ast);
    const strings = stringValued(json.ast);
    const translatable = Locale.translatable(type);
    return {
      type,
      // SAFETY: an entity's declared fields are data schemas that ask for no service.
      encode: Schema.encodeEffect(json) as Plan['encode'],
      // SAFETY: as above.
      decode: Schema.decodeEffect(json) as Plan['decode'],
      fields: Array.map(Record.toEntries(exposed), ([name, schema]) => {
        const relationship = Option.isSome(Relationship.declarationOf(schema));
        const isMany = Array.contains(many, name);
        const isTranslatable = Array.contains(translatable, name);
        const codec = Schema.toCodecJson(schema);
        return {
          name,
          predicate: Option.getOrElse(propertyOf(schema), () => className(name)),
          many: isMany,
          relationship,
          optional: SchemaAST.isOptional(schema.ast),
          translatable: isTranslatable,
          localised: isTranslatable && !isMany && !relationship && Array.contains(strings, name),
          // SAFETY: an entity's declared fields are data schemas that ask for no service.
          encodeValue: Schema.encodeUnknownEffect(codec) as Field['encodeValue'],
          // SAFETY: as above.
          decodeValue: Schema.decodeUnknownEffect(codec) as Field['decodeValue'],
        };
      }),
      classes: [
        ...Array.map(type.ancestors, className),
        ...Array.map(Correspondence.classesOf(type), (iri) => Term.namedNode(iri)),
      ],
    };
  };
  const planList = Array.map(ontology.types, planOf);
  const plans = Record.fromEntries(
    Array.map(planList, (found) => [found.type.name, found] as const),
  );
  const plan = (name: string): Option.Option<Plan> => Record.get(plans, name);

  /** The plans whose instances `rdf:type` with a class may be: its own type's, and those equivalent to it. */
  const recognised = Array.flatMap(planList, (found) => [
    [classOf(found.type), found] as const,
    ...Array.filterMap(found.type.correspondences, (correspondence) =>
      correspondence.strength === 'equivalent'
        ? Result.succeed([Term.namedNode(correspondence.iri), found] as const)
        : Result.failVoid,
    ),
  ]);
  const recognisedClasses = Array.dedupeWith(
    Array.map(recognised, ([iri]) => iri),
    (left: Term.NamedNode, right: Term.NamedNode) => left.equals(right),
  );

  const valueTerm = (
    field: Field,
    value: Schema.Json,
  ): Effect.Effect<Term.Object, Schema.SchemaError> =>
    field.relationship && Predicate.isString(value)
      ? Effect.succeed(subject(value))
      : toLiteral(value);

  const encode = (
    id: string,
    instance: Type.Instance<Types>,
  ): Effect.Effect<ReadonlyArray<Term.Quad>, RdfEncodingError> => {
    const node = subject(id);
    return Effect.gen(function* () {
      const found = yield* Effect.fromOption(plan(instance.type)).pipe(
        Effect.mapError(() => failure(node, `${instance.type} is not a type of the ontology`)),
      );
      const encoded = yield* found
        .encode(instance.fields)
        .pipe(Effect.mapError((error) => failure(node, error.message)));
      const localisation = Option.fromUndefinedOr(instance.localisation);
      const baseTerm = (field: Field, value: Schema.Json) =>
        Option.match(localisation, {
          onSome: ({ base }) =>
            field.localised && Predicate.isString(value)
              ? Effect.succeed(Term.literal(value, base))
              : valueTerm(field, value),
          onNone: () => valueTerm(field, value),
        });
      const fieldQuads = yield* Effect.forEach(
        found.fields,
        (field) =>
          Effect.forEach(
            Option.match(Record.get(encoded, field.name), {
              onNone: (): ReadonlyArray<Schema.Json> => [],
              onSome: (value): ReadonlyArray<Schema.Json> =>
                field.many && isJsonArray(value) ? value : [value],
            }),
            (value) =>
              Effect.map(baseTerm(field, value), (object) =>
                Term.quad(node, field.predicate, object),
              ),
            { concurrency: 1 },
          ),
        { concurrency: 1 },
      ).pipe(Effect.mapError((error) => failure(node, error.message)));
      const translationQuads = yield* Option.match(localisation, {
        onNone: () => Effect.succeed<ReadonlyArray<Term.Quad>>([]),
        onSome: (written) => facetQuads(node, found, written),
      });

      return [
        ...Array.map(found.classes, (type) => Term.quad(node, rdf.type, type)),
        ...Array.flatten(fieldQuads),
        ...translationQuads,
        ...Array.map(instance.statements, (statement) =>
          Term.quad(node, Term.namedNode(statement.property), statementObject(statement)),
        ),
      ];
    });
  };

  /** The most specific type of the ontology `node` has as `rdf:type`. */
  const instanceType = (dataset: Dataset.Dataset, node: Term.Subject) => {
    const types = Dataset.objectsOf(dataset, node, rdf.type, Term.defaultGraph);
    const candidates = Array.dedupeWith(
      Array.filterMap(recognised, ([iri, found]) =>
        Array.some(types, (type) => type.equals(iri)) ? Result.succeed(found) : Result.failVoid,
      ),
      (left, right) => left === right,
    );
    const specific = Array.filter(candidates, (candidate) =>
      Array.every(candidates, (other) => Array.contains(candidate.type.ancestors, other.type.name)),
    );
    return Array.match(specific, {
      onEmpty: () =>
        Effect.fail(
          failure(
            node,
            Array.isReadonlyArrayEmpty(candidates)
              ? 'it has no type of the ontology'
              : `its types ${Array.map(candidates, (candidate) => candidate.type.name).join(', ')} have no most specific one`,
          ),
        ),
      onNonEmpty: ([first]) => Effect.succeed(first),
    });
  };

  /** The value `object` stands for, if `field` would write that value back as `object` itself. */
  const heldValue = (
    field: Field,
    object: Term.Object,
  ): Effect.Effect<Option.Option<Schema.Json>> => {
    const value: Effect.Effect<Option.Option<Schema.Json>> = field.relationship
      ? Effect.succeed(idOf(object))
      : Effect.option(fromObject(object));
    return Effect.flatMap(value, (found) =>
      Option.match(found, {
        onNone: () => Effect.succeedNone,
        onSome: (json) =>
          Effect.map(Effect.option(valueTerm(field, json)), (written) =>
            Option.filter(written, (term) => term.equals(object)).pipe(Option.as(json)),
          ),
      }),
    );
  };

  /** One field's encoded value, if it has one, and the quads that hold it. */
  const fieldOf = (dataset: Dataset.Dataset, node: Term.Subject, field: Field) =>
    Effect.gen(function* () {
      const objects = Array.sort(
        Dataset.objectsOf(dataset, node, field.predicate, Term.defaultGraph),
        Term.Order,
      );
      const tagged = field.localised ? Array.filterMap(objects, taggedValue) : [];
      const held = Array.getSomes(
        yield* Effect.forEach(
          objects,
          (object) =>
            Effect.map(
              heldValue(field, object),
              Option.map((json) => [object, json] as const),
            ),
          { concurrency: 1 },
        ),
      );
      if (!field.many && held.length > 1) {
        return yield* failure(node, `${field.name} has ${held.length} values`);
      }
      const values = Array.map(held, ([, json]) => json);
      const value: Option.Option<Schema.Json> = field.many
        ? Array.isReadonlyArrayEmpty(values) && field.optional
          ? Option.none()
          : Option.some(values)
        : Array.head(values);
      if (Option.isNone(value) && !field.optional && Array.isReadonlyArrayEmpty(tagged)) {
        const [first] = objects;
        if (first !== undefined) return yield* unheld(field, node, first);
      }

      return {
        field,
        entry: Option.map(value, (present) => [field.name, present] as const),
        quads: Array.map(held, ([object]) => Term.quad(node, field.predicate, object)),
        tagged: Array.map(tagged, ([tag, object]) => ({
          tag,
          value: object.value,
          quad: Term.quad(node, field.predicate, object),
        })),
      };
    });

  /**
   * The localisation `read`'s language-tagged values make, when its localised
   * fields have no untagged value: the base locale's values as declared
   * fields, the others as facets, and the quads that hold them.
   */
  const localisationOf = (node: Term.Subject, read: ReadonlyArray<FieldRead>) =>
    Effect.gen(function* () {
      const localised = Array.filter(read, ({ field }) => field.localised);
      const values = Array.flatMap(localised, ({ field, tagged }) =>
        Array.map(tagged, (value) => ({ field, ...value })),
      );
      const tags = Array.sort(Array.dedupe(Array.map(values, ({ tag }) => tag)), Order.String);
      if (
        !Array.isReadonlyArrayNonEmpty(tags) ||
        Array.some(localised, ({ quads }) => !Array.isReadonlyArrayEmpty(quads))
      ) {
        return Option.none();
      }
      const inLocale = (tag: Locale.Tag) => Array.filter(values, (value) => value.tag === tag);
      const twice = Array.findFirst(
        values,
        (value, index) =>
          values.findIndex((other) => other.tag === value.tag && other.field === value.field) !==
          index,
      );
      if (Option.isSome(twice)) {
        const { field, tag } = twice.value;
        return yield* failure(node, `${field.name} has more than one value in ${tag}`);
      }
      const complete = (tag: Locale.Tag) =>
        Array.every(
          localised,
          ({ field }) =>
            field.optional || Array.some(inLocale(tag), (value) => value.field === field),
        );
      const preferred = Option.flatMap(Option.fromUndefinedOr(options.baseLocale), Locale.parse);
      const base = Option.getOrElse(
        Option.orElse(
          Option.filter(preferred, (tag) => Array.contains(tags, tag)),
          () => Array.findFirst(tags, complete),
        ),
        () => Array.headNonEmpty(tags),
      );
      const facets = yield* Effect.forEach(
        Array.filter(tags, (tag) => tag !== base),
        (tag) =>
          Effect.map(
            Effect.forEach(
              inLocale(tag),
              ({ field, value }) =>
                Effect.map(field.decodeValue(value), (decoded) => [field.name, decoded] as const),
              { concurrency: 1 },
            ),
            (entries): readonly [Locale.Tag, Locale.Facet] => [
              tag,
              { fields: Record.fromEntries(entries), revision: 0, lineage: Option.none() },
            ],
          ),
        { concurrency: 1 },
      ).pipe(Effect.mapError((error) => failure(node, error.message)));

      const localisation: Locale.Localisation = {
        base,
        revision: 0,
        facets: Record.fromEntries(facets),
      };
      return Option.some({
        localisation,
        entries: Array.map(inLocale(base), ({ field, value }): readonly [string, Schema.Json] => [
          field.name,
          value,
        ]),
        quads: Array.map(values, ({ quad }) => quad),
      });
    });

  /** The instance `node` names, and the quads of `dataset` it holds. */
  const decodeHeld = (dataset: Dataset.Dataset, node: Term.Subject) =>
    Effect.gen(function* () {
      const id = yield* Effect.fromOption(idOf(node)).pipe(
        Effect.mapError(() => failure(node, 'it is not under the base')),
      );
      const found = yield* instanceType(dataset, node);
      const read = yield* Effect.forEach(found.fields, (field) => fieldOf(dataset, node, field), {
        concurrency: 1,
      });
      const localised = yield* localisationOf(node, read);
      const fields = yield* found
        .decode(
          Record.fromEntries([
            ...Array.getSomes(Array.map(read, (field) => field.entry)),
            ...Option.match(localised, { onNone: () => [], onSome: ({ entries }) => entries }),
          ]),
        )
        .pipe(Effect.mapError((error) => failure(node, error.message)));

      const fieldQuads = [
        ...Array.flatMap(read, (field) => field.quads),
        ...Option.match(localised, { onNone: () => [], onSome: ({ quads }) => quads }),
      ];
      const isWrittenClass = (quad: Term.Quad) =>
        quad.predicate.equals(rdf.type) &&
        Array.some(found.classes, (namedNode) => namedNode.equals(quad.object));
      const others = Array.sort(
        Array.filter(
          Dataset.match(dataset, { subject: node, graph: Term.defaultGraph }),
          (quad) => !isWrittenClass(quad) && !Array.some(fieldQuads, (held) => held.equals(quad)),
        ),
        Term.QuadOrder,
      );
      const statements = Array.getSomes(
        Array.map(others, (quad) =>
          Option.map(statementOf(quad), (statement) => [quad, statement] as const),
        ),
      );
      const instance: Exposed<Type.Any> = {
        type: found.type.name,
        fields,
        statements: Array.map(statements, ([, statement]) => statement),
        ...Option.match(localised, {
          onNone: () => ({}),
          onSome: ({ localisation }) => ({ localisation }),
        }),
      };
      return {
        // SAFETY: `found` is the plan of a type of `ontology`, and `fields` decoded through its exposed fields.
        decoded: { id, instance: instance as Exposed<Types> } satisfies Decoded<Types>,
        held: [
          ...Dataset.match(dataset, {
            subject: node,
            predicate: rdf.type,
            graph: Term.defaultGraph,
          }).filter(isWrittenClass),
          ...fieldQuads,
          ...Array.map(statements, ([quad]) => quad),
        ],
      };
    });

  const decode = (
    dataset: Dataset.Dataset,
    node: Term.Subject,
  ): Effect.Effect<Decoded<Types>, RdfEncodingError> =>
    Effect.map(decodeHeld(dataset, node), ({ decoded }) => decoded);

  /** Every subject of `dataset` typed with a class an instance type is recognised by, in term order. */
  const instancesIn = (dataset: Dataset.Dataset) =>
    Array.sort(
      Array.dedupeWith(
        Array.flatMap(recognisedClasses, (iri) =>
          Dataset.subjectsOf(dataset, rdf.type, iri, Term.defaultGraph),
        ),
        (left: Term.Subject, right: Term.Subject) => left.equals(right),
      ),
      Term.Order,
    );

  const decodeAll = (dataset: Dataset.Dataset) =>
    Effect.forEach(instancesIn(dataset), (node) => decode(dataset, node), { concurrency: 1 });

  const importAll = (dataset: Dataset.Dataset) =>
    Effect.map(
      Effect.forEach(instancesIn(dataset), (node) => decodeHeld(dataset, node), {
        concurrency: 1,
      }),
      (read) => ({
        instances: Array.map(read, ({ decoded }) => decoded),
        rest: Dataset.difference(
          dataset,
          Dataset.fromIterable(Array.flatMap(read, ({ held }) => held)),
        ),
      }),
    );

  return {
    ontology,
    options,
    classOf,
    subject,
    idOf,
    predicateOf: (type, field) =>
      Option.map(
        Option.flatMap(plan(type.name), (found) =>
          Array.findFirst(found.fields, (candidate) => candidate.name === field),
        ),
        (found) => found.predicate,
      ),
    encode,
    decode,
    decodeAll,
    importAll,
  };
};

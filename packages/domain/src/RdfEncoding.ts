/**
 * The RDF encoding of an effect-domain ontology: each instance as one subject,
 * typed with its instance type and the published classes its type corresponds
 * to, its declared fields as properties, its relationships as IRIs and its
 * open statements re-emitted as they were imported.
 *
 * @since 0.1.0
 */
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as P from 'effect/Predicate';
import * as R from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaAST from 'effect/SchemaAST';
import * as Correspondence from '@thomasfosterau/effect-domain/Correspondence';
import * as FieldRole from '@thomasfosterau/effect-domain/FieldRole';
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
   * sensitive fields; and its open statements.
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
}

/** A type's exposed fields in their canonical JSON form (`Schema.toCodecJson`). */
type Encoded = R.ReadonlyRecord<string, Schema.Json>;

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
  SchemaAST.isUnion(ast) ? Arr.some(ast.types, SchemaAST.isArrays) : SchemaAST.isArrays(ast);

/** The names of the fields whose JSON form is an array, among those `json` encodes. */
const arrayValued = (json: SchemaAST.AST): ReadonlyArray<string> => {
  const encoded = SchemaAST.toEncoded(json);
  return SchemaAST.isObjects(encoded)
    ? Arr.filterMap(encoded.propertySignatures, (signature) =>
        P.isString(signature.name) && isArrays(signature.type)
          ? Result.succeed(signature.name)
          : Result.failVoid,
      )
    : [];
};

const propertyOf = (schema: Schema.Constraint): Option.Option<Term.NamedNode> =>
  Option.flatMap(
    Option.fromUndefinedOr(Schema.resolveAnnotations(schema)?.[Resource.PropertyKey]),
    (property) =>
      P.hasProperty(property, 'predicate') && Term.isNamedNode(property.predicate)
        ? Option.some(property.predicate)
        : Option.none(),
  );

const JsonValue = Schema.fromJsonString(Schema.Json);
const decodeJson = Schema.decodeUnknownEffect(JsonValue);
const encodeJson = Schema.encodeUnknownEffect(JsonValue);

const integerTypes = Arr.map(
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
  if (P.isString(value)) return Effect.succeed(Term.literal(value));
  if (P.isBoolean(value)) return Effect.succeed(Term.literal(String(value), xsd.boolean));
  if (P.isNumber(value)) {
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
  if (Arr.contains(numericTypes, datatype)) return Effect.succeed(Number(term.value));
  if (datatype === rdf.JSON.value) return decodeJson(term.value);
  return Effect.succeed(term.value);
};

const failure = (at: Term.Term, message: string) =>
  new RdfEncodingError({ subject: at.toString(), message });

const isReference = Schema.is(OpenStatement.Reference);

const isJsonArray = (value: Schema.Json): value is Schema.JsonArray => Arr.isArray(value);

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
  if (!Term.isLiteral(object) || object.direction !== undefined) return Option.none();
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
    return {
      type,
      // SAFETY: an entity's declared fields are data schemas that ask for no service.
      encode: Schema.encodeEffect(json) as Plan['encode'],
      // SAFETY: as above.
      decode: Schema.decodeEffect(json) as Plan['decode'],
      fields: Arr.map(R.toEntries(exposed), ([name, schema]) => ({
        name,
        predicate: Option.getOrElse(propertyOf(schema), () => className(name)),
        many: Arr.contains(many, name),
        relationship: Option.isSome(Relationship.declarationOf(schema)),
        optional: SchemaAST.isOptional(schema.ast),
      })),
      classes: [
        ...Arr.map(type.ancestors, className),
        ...Arr.map(Correspondence.classesOf(type), (iri) => Term.namedNode(iri)),
      ],
    };
  };
  const planList = Arr.map(ontology.types, planOf);
  const plans = R.fromEntries(Arr.map(planList, (found) => [found.type.name, found] as const));
  const plan = (name: string): Option.Option<Plan> => R.get(plans, name);

  /** The plans whose instances `rdf:type` with a class may be: its own type's, and those equivalent to it. */
  const recognised = Arr.flatMap(planList, (found) => [
    [classOf(found.type), found] as const,
    ...Arr.filterMap(found.type.correspondences, (correspondence) =>
      correspondence.strength === 'equivalent'
        ? Result.succeed([Term.namedNode(correspondence.iri), found] as const)
        : Result.failVoid,
    ),
  ]);
  const recognisedClasses = Arr.dedupeWith(
    Arr.map(recognised, ([iri]) => iri),
    (a: Term.NamedNode, b: Term.NamedNode) => a.equals(b),
  );

  const valueTerm = (
    field: Field,
    value: Schema.Json,
  ): Effect.Effect<Term.Object, Schema.SchemaError> =>
    field.relationship && P.isString(value) ? Effect.succeed(subject(value)) : toLiteral(value);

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
      const fieldQuads = yield* Effect.forEach(
        found.fields,
        (field) =>
          Effect.forEach(
            Option.match(R.get(encoded, field.name), {
              onNone: (): ReadonlyArray<Schema.Json> => [],
              onSome: (value): ReadonlyArray<Schema.Json> =>
                field.many && isJsonArray(value) ? value : [value],
            }),
            (value) =>
              Effect.map(valueTerm(field, value), (object) =>
                Term.quad(node, field.predicate, object),
              ),
            { concurrency: 1 },
          ),
        { concurrency: 1 },
      ).pipe(Effect.mapError((error) => failure(node, error.message)));
      return [
        ...Arr.map(found.classes, (type) => Term.quad(node, rdf.type, type)),
        ...Arr.flatten(fieldQuads),
        ...Arr.map(instance.statements, (statement) =>
          Term.quad(node, Term.namedNode(statement.property), statementObject(statement)),
        ),
      ];
    });
  };

  /** The most specific type of the ontology `node` has as `rdf:type`. */
  const instanceType = (dataset: Dataset.Dataset, node: Term.Subject) => {
    const types = Dataset.objectsOf(dataset, node, rdf.type, Term.defaultGraph);
    const candidates = Arr.dedupeWith(
      Arr.filterMap(recognised, ([iri, found]) =>
        Arr.some(types, (type) => type.equals(iri)) ? Result.succeed(found) : Result.failVoid,
      ),
      (a, b) => a === b,
    );
    const specific = Arr.filter(candidates, (candidate) =>
      Arr.every(candidates, (other) => Arr.contains(candidate.type.ancestors, other.type.name)),
    );
    return Arr.match(specific, {
      onEmpty: () =>
        Effect.fail(
          failure(
            node,
            Arr.isReadonlyArrayEmpty(candidates)
              ? 'it has no type of the ontology'
              : `its types ${Arr.map(candidates, (c) => c.type.name).join(', ')} have no most specific one`,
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
      const objects = Arr.sort(
        Dataset.objectsOf(dataset, node, field.predicate, Term.defaultGraph),
        Term.Order,
      );
      const held = Arr.getSomes(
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
      const values = Arr.map(held, ([, json]) => json);
      const value: Option.Option<Schema.Json> = field.many
        ? Arr.isReadonlyArrayEmpty(values) && field.optional
          ? Option.none()
          : Option.some(values)
        : Arr.head(values);
      if (Option.isNone(value) && !field.optional) {
        const [first] = objects;
        if (first !== undefined) return yield* unheld(field, node, first);
      }
      return {
        entry: Option.map(value, (present) => [field.name, present] as const),
        quads: Arr.map(held, ([object]) => Term.quad(node, field.predicate, object)),
      };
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
      const fields = yield* found
        .decode(R.fromEntries(Arr.getSomes(Arr.map(read, (field) => field.entry))))
        .pipe(Effect.mapError((error) => failure(node, error.message)));
      const fieldQuads = Arr.flatMap(read, (field) => field.quads);
      const isWrittenClass = (quad: Term.Quad) =>
        quad.predicate.equals(rdf.type) && Arr.some(found.classes, (c) => c.equals(quad.object));
      const others = Arr.sort(
        Arr.filter(
          Dataset.match(dataset, { subject: node, graph: Term.defaultGraph }),
          (quad) => !isWrittenClass(quad) && !Arr.some(fieldQuads, (held) => held.equals(quad)),
        ),
        Term.QuadOrder,
      );
      const statements = Arr.getSomes(
        Arr.map(others, (quad) =>
          Option.map(statementOf(quad), (statement) => [quad, statement] as const),
        ),
      );
      const instance: Exposed<Type.Any> = {
        type: found.type.name,
        fields,
        statements: Arr.map(statements, ([, statement]) => statement),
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
          ...Arr.map(statements, ([quad]) => quad),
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
    Arr.sort(
      Arr.dedupeWith(
        Arr.flatMap(recognisedClasses, (iri) =>
          Dataset.subjectsOf(dataset, rdf.type, iri, Term.defaultGraph),
        ),
        (a: Term.Subject, b: Term.Subject) => a.equals(b),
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
        instances: Arr.map(read, ({ decoded }) => decoded),
        rest: Dataset.difference(
          dataset,
          Dataset.fromIterable(Arr.flatMap(read, ({ held }) => held)),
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
          Arr.findFirst(found.fields, (f) => f.name === field),
        ),
        (found) => found.predicate,
      ),
    encode,
    decode,
    decodeAll,
    importAll,
  };
};

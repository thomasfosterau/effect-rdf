/**
 * Scaffolds effect-domain declarations from a published ontology, once: the
 * chosen classes become `Type.make` calls with their supertypes, fields and
 * correspondences filled in, and the app owns and edits the code from then
 * on (ADR-0009). Nothing is regenerated.
 *
 * @since 0.1.0
 */
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as R from 'effect/Record';
import * as Schema from 'effect/Schema';
import * as Str from 'effect/String';
import * as Dataset from '@thomasfosterau/effect-rdf/Dataset';
import * as Term from '@thomasfosterau/effect-rdf/Term';
import { owl, rdf, rdfs, xsd } from '@thomasfosterau/effect-rdf/Vocab';

/**
 * What to scaffold, and from where the code imports the kernel.
 *
 * @since 0.1.0
 * @category models
 */
export interface Options {
  /**
   * The IRIs of the classes to scaffold, in order. Every class the ontology
   * names (`owl:Class` or `rdfs:Class`) when omitted or empty.
   */
  readonly classes?: ReadonlyArray<string>;
  /** The module the code imports effect-domain from; `@thomasfosterau/effect-domain` by default. */
  readonly from?: string;
  /** Where the ontology came from, named in the header comment. */
  readonly source?: string;
}

/**
 * A class that cannot be scaffolded: unknown to the ontology, named like
 * another chosen class, or in a subclass cycle with others.
 *
 * @since 0.1.0
 * @category errors
 */
export class ScaffoldError extends Schema.TaggedError<
  ScaffoldError,
  { readonly brand: unique symbol }
>()('ScaffoldError', {
  message: Schema.String,
}) {}

const skos = (local: string) => Term.namedNode(`http://www.w3.org/2004/02/skos/core#${local}`);
const schemaOrg = (local: string) => [
  Term.namedNode(`https://schema.org/${local}`),
  Term.namedNode(`http://schema.org/${local}`),
];

/** The part of an IRI after its last `#` or `/`. */
const localName = (iri: string): string =>
  iri.slice(Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/')) + 1);

const words = (iri: string): ReadonlyArray<string> =>
  Arr.filter(localName(iri).split(/[^A-Za-z0-9]+/), Str.isNonEmpty);

const identifier = (name: string): string => (/^[0-9]/.test(name) ? `_${name}` : name);

// Bindings the generated module declares itself, which a class must not shadow.
const reserved = ['Correspondence', 'Ontology', 'Relationship', 'Schema', 'Type'];

const typeName = (iri: string): string => {
  const name = identifier(Arr.join(Arr.map(words(iri), Str.capitalize), '')) || 'Class';
  return Arr.contains(reserved, name) ? `${name}Class` : name;
};

const fieldName = (iri: string): string =>
  identifier(Str.uncapitalize(Arr.join(Arr.map(words(iri), Str.capitalize), ''))) || 'property';

// A JavaScript string literal: `\`, `"` and line terminators as `\uXXXX` escapes.
const quote = (value: string): string =>
  `"${value.replaceAll(
    /[\\"\n\r\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )}"`;

const named = (terms: ReadonlyArray<Term.Term>): ReadonlyArray<string> =>
  Arr.sort(Arr.dedupe(Arr.map(Arr.filter(terms, Term.isNamedNode), (t) => t.value)), Order.String);

const objects = (
  dataset: Dataset.Dataset,
  subject: string,
  predicates: ReadonlyArray<Term.NamedNode>,
) => named(Arr.flatMap(predicates, (p) => Dataset.objectsOf(dataset, Term.namedNode(subject), p)));

const subjects = (
  dataset: Dataset.Dataset,
  predicates: ReadonlyArray<Term.NamedNode>,
  object: string,
) => named(Arr.flatMap(predicates, (p) => Dataset.subjectsOf(dataset, p, Term.namedNode(object))));

const integerTypes = [
  'integer',
  'int',
  'long',
  'short',
  'byte',
  'nonNegativeInteger',
  'positiveInteger',
  'negativeInteger',
  'nonPositiveInteger',
  'unsignedLong',
  'unsignedInt',
  'unsignedShort',
  'unsignedByte',
];

/** The schema expression for a datatype range; a string for anything not numeric or boolean. */
const datatypeSchema = (range: Option.Option<string>): string =>
  Option.match(range, {
    onNone: () => 'Schema.String',
    onSome: (iri) =>
      !iri.startsWith(xsd.base)
        ? 'Schema.String'
        : Arr.contains(integerTypes, iri.slice(xsd.base.length))
          ? 'Schema.Int'
          : Arr.contains(['decimal', 'double', 'float'], iri.slice(xsd.base.length))
            ? 'Schema.Number'
            : iri === xsd.boolean.value
              ? 'Schema.Boolean'
              : 'Schema.String',
  });

/** The comment of a term, preferring an untagged or English one. */
const commentOf = (dataset: Dataset.Dataset, iri: string): Option.Option<string> => {
  const comments = Arr.filter(
    Dataset.objectsOf(dataset, Term.namedNode(iri), rdfs.comment),
    Term.isLiteral,
  );
  return Option.map(
    Option.orElse(
      Arr.findFirst(comments, (c) => c.language === '' || c.language.startsWith('en')),
      () => Arr.head(comments),
    ),
    (c) => c.value.trim().replaceAll('*/', '*\u2215'),
  );
};

const docComment = (comment: Option.Option<string>, indent: string): ReadonlyArray<string> =>
  Option.match(comment, {
    onNone: () => [],
    onSome: (text) => [
      `${indent}/**`,
      ...Arr.map(text.split(/\r\n|[\r\n\u2028\u2029]/), (line) =>
        `${indent} * ${line.trim()}`.trimEnd(),
      ),
      `${indent} */`,
    ],
  });

interface Plan {
  readonly iri: string;
  readonly name: string;
  readonly supertypes: ReadonlyArray<string>;
}

/** `plans` after `done`, supertypes first, or the classes left in a cycle. */
const ordered = (
  plans: ReadonlyArray<Plan>,
  done: ReadonlyArray<Plan> = [],
): Effect.Effect<ReadonlyArray<Plan>, ScaffoldError> => {
  if (Arr.isReadonlyArrayEmpty(plans)) return Effect.succeed(done);
  const doneIris = Arr.map(done, (plan) => plan.iri);
  const isReady = (plan: Plan) => Arr.every(plan.supertypes, (s) => Arr.contains(doneIris, s));
  const ready = Arr.filter(plans, isReady);
  return Arr.isReadonlyArrayEmpty(ready)
    ? Effect.fail(
        new ScaffoldError({
          message: `${Arr.join(
            Arr.map(plans, (p) => p.iri),
            ', ',
          )} are subclasses of each other`,
        }),
      )
    : ordered(
        Arr.filter(plans, (plan) => !isReady(plan)),
        [...done, ...ready],
      );
};

/**
 * The TypeScript module declaring `options.classes` of `dataset` as
 * effect-domain types, and an `ontology` of them. Each type:
 *
 * - is equivalent to the class it came from, and takes the class's
 *   `owl:equivalentClass` and `skos:exactMatch` terms as equivalent, its
 *   `rdfs:subClassOf` and `skos:broadMatch` terms outside the chosen classes
 *   as narrower, and its `skos:closeMatch` terms as close;
 * - has the chosen classes it is an `rdfs:subClassOf` as supertypes;
 * - declares, as optional fields equivalent to the property, every property
 *   whose `rdfs:domain` (or Schema.org `domainIncludes`) is the class: a
 *   relationship when its range is a chosen class, otherwise a string,
 *   integer, number or boolean by its XSD range, single-valued when the
 *   property is an `owl:FunctionalProperty` and an array otherwise;
 * - carries the class's `rdfs:comment` as its doc comment.
 *
 * Fails `ScaffoldError` for a chosen class the ontology does not mention, two
 * classes or two properties of one type that would get one name, or a
 * subclass cycle.
 *
 * @since 0.1.0
 * @category scaffolding
 */
export const scaffold = (
  dataset: Dataset.Dataset,
  options: Options = {},
): Effect.Effect<string, ScaffoldError> =>
  Effect.gen(function* () {
    const declared = subjects(dataset, [rdf.type], owl.Class.value).concat(
      subjects(dataset, [rdf.type], rdfs.Class.value),
    );
    const chosen = Arr.dedupe(
      Arr.isReadonlyArrayNonEmpty(options.classes ?? []) ? (options.classes ?? []) : declared,
    );
    const unknown = Arr.findFirst(chosen, (iri) =>
      Arr.isReadonlyArrayEmpty(Dataset.match(dataset, { subject: Term.namedNode(iri) })),
    );
    if (Option.isSome(unknown)) {
      return yield* new ScaffoldError({
        message: `the ontology says nothing about ${unknown.value}`,
      });
    }
    const plans = Arr.map(chosen, (iri): Plan => ({
      iri,
      name: typeName(iri),
      supertypes: Arr.filter(
        objects(dataset, iri, [rdfs.subClassOf]),
        (s) => s !== iri && Arr.contains(chosen, s),
      ),
    }));
    const twin = Arr.findFirst(plans, (plan) =>
      Arr.findFirst(plans, (other) => other.iri !== plan.iri && other.name === plan.name),
    );
    if (Option.isSome(twin)) {
      return yield* new ScaffoldError({
        message: `${twin.value.iri} would be named ${twin.value.name}, like another chosen class`,
      });
    }
    const nameOf = R.fromEntries(Arr.map(plans, (plan) => [plan.iri, plan.name] as const));
    const sorted = yield* ordered(plans);
    const fieldsOf = (iri: string) =>
      Arr.map(
        subjects(dataset, [rdfs.domain, ...schemaOrg('domainIncludes')], iri),
        (property) => ({ property, name: fieldName(property) }),
      );
    const inheritedOf = (plan: Plan): ReadonlyArray<string> =>
      Arr.flatMap(plan.supertypes, (s) =>
        Option.match(
          Arr.findFirst(plans, (p) => p.iri === s),
          {
            onNone: () => [],
            onSome: (p) => [...Arr.map(fieldsOf(p.iri), (f) => f.name), ...inheritedOf(p)],
          },
        ),
      );
    const blocks = yield* Effect.forEach(
      sorted,
      Effect.fnUntraced(function* (plan) {
        const inherited = inheritedOf(plan);
        const fields = Arr.filter(
          fieldsOf(plan.iri),
          (field) => !Arr.contains(inherited, field.name),
        );
        const clash = Arr.findFirst(fields, (field) =>
          Arr.findFirst(
            fields,
            (other) => other.property !== field.property && other.name === field.name,
          ),
        );
        if (Option.isSome(clash)) {
          return yield* new ScaffoldError({
            message: `${plan.iri} has two properties named ${clash.value.name}`,
          });
        }
        const fieldLines = Arr.flatMap(fields, ({ property, name }) => {
          const functional = Arr.contains(
            objects(dataset, property, [rdf.type]),
            owl.FunctionalProperty.value,
          );
          const range = Arr.head(
            objects(dataset, property, [rdfs.range, ...schemaOrg('rangeIncludes')]),
          );
          const target = Option.flatMap(range, (r) => R.get(nameOf, r));
          const annotated = (field: string) =>
            `${field}.pipe(Correspondence.annotate(Correspondence.equivalent(${quote(property)})))`;
          const fieldSchema = Option.match(target, {
            onSome: (rangeName) =>
              annotated(`Relationship.${functional ? 'one' : 'many'}(${quote(rangeName)})`),
            onNone: () =>
              annotated(
                functional ? datatypeSchema(range) : `Schema.Array(${datatypeSchema(range)})`,
              ),
          });
          return [
            ...docComment(commentOf(dataset, property), '    '),
            `    ${name}: Schema.optionalKey(`,
            `      ${fieldSchema},`,
            '    ),',
          ];
        });
        const correspondences = Arr.dedupeWith(
          [
            { strength: 'equivalent', iri: plan.iri },
            ...Arr.map(
              objects(dataset, plan.iri, [owl.equivalentClass, skos('exactMatch')]),
              (iri) => ({
                strength: 'equivalent',
                iri,
              }),
            ),
            ...Arr.map(
              Arr.filter(
                objects(dataset, plan.iri, [rdfs.subClassOf, skos('broadMatch')]),
                (iri) => !Arr.contains(chosen, iri),
              ),
              (iri) => ({ strength: 'narrower', iri }),
            ),
            ...Arr.map(objects(dataset, plan.iri, [skos('closeMatch')]), (iri) => ({
              strength: 'close',
              iri,
            })),
          ],
          (a, b) => a.iri === b.iri,
        );
        return [
          ...docComment(commentOf(dataset, plan.iri), ''),
          `export const ${plan.name} = Type.make(${quote(plan.name)}, {`,
          ...(Arr.isReadonlyArrayNonEmpty(plan.supertypes)
            ? [
                `  supertypes: [${Arr.join(
                  Arr.map(plan.supertypes, (s) => nameOf[s] ?? s),
                  ', ',
                )}],`,
              ]
            : []),
          ...(Arr.isReadonlyArrayNonEmpty(fieldLines)
            ? ['  fields: {', ...fieldLines, '  },']
            : []),
          '  correspondences: [',
          ...Arr.map(correspondences, (c) => `    Correspondence.${c.strength}(${quote(c.iri)}),`),
          '  ],',
          '});',
        ].join('\n');
      }),
      { concurrency: 1 },
    );
    const usesRelationship = Arr.some(blocks, (block) => block.includes('Relationship.'));
    const kernel = Arr.join(
      ['Correspondence', 'Ontology', ...(usesRelationship ? ['Relationship'] : []), 'Type'],
      ', ',
    );
    return (
      [
        [
          '/**',
          ` * Scaffolded by effect-domain-scaffold${options.source === undefined ? '' : ` from ${options.source}`}.`,
          " * This code is the app's own now: edit it freely; it is never regenerated.",
          ' */',
          `import { ${kernel} } from ${quote(options.from ?? '@thomasfosterau/effect-domain')};`,
          'import * as Schema from "effect/Schema";',
        ].join('\n'),
        ...blocks,
        `export const ontology = Ontology.make([${Arr.join(
          Arr.map(sorted, (p) => p.name),
          ', ',
        )}]);`,
      ].join('\n\n') + '\n'
    );
  });

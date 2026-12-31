/**
 * Scaffolds effect-domain declarations from a published ontology, once: the
 * chosen classes become `Type.make` calls with their supertypes, fields and
 * correspondences filled in, and the app owns and edits the code from then
 * on (ADR-0009). Nothing is regenerated.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Record from 'effect/Record';
import * as Schema from 'effect/Schema';
import * as String from 'effect/String';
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
  Array.filter(localName(iri).split(/[^A-Za-z0-9]+/), String.isNonEmpty);

const identifier = (name: string): string => (/^[0-9]/.test(name) ? `_${name}` : name);

// Bindings the generated module declares itself, which a class must not shadow.
const reserved = ['Correspondence', 'Ontology', 'Relationship', 'Schema', 'Type'];

const typeName = (iri: string): string => {
  const name = identifier(Array.join(Array.map(words(iri), String.capitalize), '')) || 'Class';
  return Array.contains(reserved, name) ? `${name}Class` : name;
};

const fieldName = (iri: string): string =>
  identifier(String.uncapitalize(Array.join(Array.map(words(iri), String.capitalize), ''))) ||
  'property';

// A JavaScript string literal: `\`, `"` and line terminators as `\uXXXX` escapes.
const quote = (value: string): string =>
  `"${value.replaceAll(
    /[\\"\n\r\u2028\u2029]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )}"`;

const named = (terms: ReadonlyArray<Term.Term>): ReadonlyArray<string> =>
  Array.sort(
    Array.dedupe(Array.map(Array.filter(terms, Term.isNamedNode), (term) => term.value)),
    Order.String,
  );

const objects = (
  dataset: Dataset.Dataset,
  subject: string,
  predicates: ReadonlyArray<Term.NamedNode>,
) =>
  named(
    Array.flatMap(predicates, (predicate) =>
      Dataset.objectsOf(dataset, Term.namedNode(subject), predicate),
    ),
  );

const subjects = (
  dataset: Dataset.Dataset,
  predicates: ReadonlyArray<Term.NamedNode>,
  object: string,
) =>
  named(
    Array.flatMap(predicates, (predicate) =>
      Dataset.subjectsOf(dataset, predicate, Term.namedNode(object)),
    ),
  );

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
        : Array.contains(integerTypes, iri.slice(xsd.base.length))
          ? 'Schema.Int'
          : Array.contains(['decimal', 'double', 'float'], iri.slice(xsd.base.length))
            ? 'Schema.Number'
            : iri === xsd.boolean.value
              ? 'Schema.Boolean'
              : 'Schema.String',
  });

/** The comment of a term, preferring an untagged or English one. */
const commentOf = (dataset: Dataset.Dataset, iri: string): Option.Option<string> => {
  const comments = Array.filter(
    Dataset.objectsOf(dataset, Term.namedNode(iri), rdfs.comment),
    Term.isLiteral,
  );
  return Option.map(
    Option.orElse(
      Array.findFirst(
        comments,
        (comment) => comment.language === '' || comment.language.startsWith('en'),
      ),
      () => Array.head(comments),
    ),
    (literal) => literal.value.trim().replaceAll('*/', '*\u2215'),
  );
};

const docComment = (comment: Option.Option<string>, indent: string): ReadonlyArray<string> =>
  Option.match(comment, {
    onNone: () => [],
    onSome: (text) => [
      `${indent}/**`,
      ...Array.map(text.split(/\r\n|[\r\n\u2028\u2029]/), (line) =>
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
  if (Array.isReadonlyArrayEmpty(plans)) return Effect.succeed(done);
  const doneIris = Array.map(done, (plan) => plan.iri);
  const isReady = (plan: Plan) =>
    Array.every(plan.supertypes, (supertype) => Array.contains(doneIris, supertype));
  const ready = Array.filter(plans, isReady);
  return Array.isReadonlyArrayEmpty(ready)
    ? Effect.fail(
        new ScaffoldError({
          message: `${Array.join(
            Array.map(plans, (plan) => plan.iri),
            ', ',
          )} are subclasses of each other`,
        }),
      )
    : ordered(
        Array.filter(plans, (plan) => !isReady(plan)),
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
    const chosen = Array.dedupe(
      Array.isReadonlyArrayNonEmpty(options.classes ?? []) ? (options.classes ?? []) : declared,
    );
    const unknown = Array.findFirst(chosen, (iri) =>
      Array.isReadonlyArrayEmpty(Dataset.match(dataset, { subject: Term.namedNode(iri) })),
    );
    if (Option.isSome(unknown)) {
      return yield* new ScaffoldError({
        message: `the ontology says nothing about ${unknown.value}`,
      });
    }
    const plans = Array.map(chosen, (iri): Plan => ({
      iri,
      name: typeName(iri),
      supertypes: Array.filter(
        objects(dataset, iri, [rdfs.subClassOf]),
        (text) => text !== iri && Array.contains(chosen, text),
      ),
    }));
    const twin = Array.findFirst(plans, (plan) =>
      Array.findFirst(plans, (other) => other.iri !== plan.iri && other.name === plan.name),
    );
    if (Option.isSome(twin)) {
      return yield* new ScaffoldError({
        message: `${twin.value.iri} would be named ${twin.value.name}, like another chosen class`,
      });
    }
    const nameOf = Record.fromEntries(Array.map(plans, (plan) => [plan.iri, plan.name] as const));
    const sorted = yield* ordered(plans);
    const fieldsOf = (iri: string) =>
      Array.map(
        subjects(dataset, [rdfs.domain, ...schemaOrg('domainIncludes')], iri),
        (property) => ({ property, name: fieldName(property) }),
      );
    const inheritedOf = (plan: Plan): ReadonlyArray<string> =>
      Array.flatMap(plan.supertypes, (supertype) =>
        Option.match(
          Array.findFirst(plans, (part) => part.iri === supertype),
          {
            onNone: () => [],
            onSome: (part) => [
              ...Array.map(fieldsOf(part.iri), (field) => field.name),
              ...inheritedOf(part),
            ],
          },
        ),
      );
    const blocks = yield* Effect.forEach(
      sorted,
      Effect.fnUntraced(function* (plan) {
        const inherited = inheritedOf(plan);
        const fields = Array.filter(
          fieldsOf(plan.iri),
          (field) => !Array.contains(inherited, field.name),
        );
        const clash = Array.findFirst(fields, (field) =>
          Array.findFirst(
            fields,
            (other) => other.property !== field.property && other.name === field.name,
          ),
        );
        if (Option.isSome(clash)) {
          return yield* new ScaffoldError({
            message: `${plan.iri} has two properties named ${clash.value.name}`,
          });
        }

        const fieldLines = Array.flatMap(fields, ({ property, name }) => {
          const functional = Array.contains(
            objects(dataset, property, [rdf.type]),
            owl.FunctionalProperty.value,
          );
          const range = Array.head(
            objects(dataset, property, [rdfs.range, ...schemaOrg('rangeIncludes')]),
          );
          const target = Option.flatMap(range, (raw) => Record.get(nameOf, raw));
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
        const correspondences = Array.dedupeWith(
          [
            { strength: 'equivalent', iri: plan.iri },
            ...Array.map(
              objects(dataset, plan.iri, [owl.equivalentClass, skos('exactMatch')]),
              (iri) => ({
                strength: 'equivalent',
                iri,
              }),
            ),
            ...Array.map(
              Array.filter(
                objects(dataset, plan.iri, [rdfs.subClassOf, skos('broadMatch')]),
                (iri) => !Array.contains(chosen, iri),
              ),
              (iri) => ({ strength: 'narrower', iri }),
            ),
            ...Array.map(objects(dataset, plan.iri, [skos('closeMatch')]), (iri) => ({
              strength: 'close',
              iri,
            })),
          ],
          (left, right) => left.iri === right.iri,
        );
        return [
          ...docComment(commentOf(dataset, plan.iri), ''),
          `export const ${plan.name} = Type.make(${quote(plan.name)}, {`,
          ...(Array.isReadonlyArrayNonEmpty(plan.supertypes)
            ? [
                `  supertypes: [${Array.join(
                  Array.map(plan.supertypes, (supertype) => nameOf[supertype] ?? supertype),
                  ', ',
                )}],`,
              ]
            : []),
          ...(Array.isReadonlyArrayNonEmpty(fieldLines)
            ? ['  fields: {', ...fieldLines, '  },']
            : []),
          '  correspondences: [',
          ...Array.map(
            correspondences,
            (correspondence) =>
              `    Correspondence.${correspondence.strength}(${quote(correspondence.iri)}),`,
          ),
          '  ],',
          '});',
        ].join('\n');
      }),
      { concurrency: 1 },
    );

    const usesRelationship = Array.some(blocks, (block) => block.includes('Relationship.'));
    const kernel = Array.join(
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
        `export const ontology = Ontology.make([${Array.join(
          Array.map(sorted, (plan) => plan.name),
          ', ',
        )}]);`,
      ].join('\n\n') + '\n'
    );
  });

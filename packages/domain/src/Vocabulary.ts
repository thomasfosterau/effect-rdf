/**
 * An app's ontology published as RDFS, from the declarations its RDF
 * encoding reads, with each correspondence written as the OWL, RDFS or SKOS
 * term its strength names (effect-domain ADR-0009).
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import type * as Schema from 'effect/Schema';
import * as Correspondence from '@thomasfosterau/effect-domain/Correspondence';
import * as FieldRole from '@thomasfosterau/effect-domain/FieldRole';
import * as Relationship from '@thomasfosterau/effect-domain/Relationship';
import type * as Type from '@thomasfosterau/effect-domain/Type';
import * as Dataset from '@thomasfosterau/effect-rdf/Dataset';
import * as Term from '@thomasfosterau/effect-rdf/Term';
import { rdf, rdfs } from '@thomasfosterau/effect-rdf/Vocab';
import type * as RdfEncoding from './RdfEncoding.ts';

/** One field a type declares itself, under a predicate of the app's vocabulary. */
interface Declared {
  readonly type: Type.Any;
  readonly name: string;
  readonly schema: Schema.Constraint;
  readonly predicate: Term.NamedNode;
}

const correspondenceQuads = (
  term: Term.NamedNode,
  correspondences: ReadonlyArray<Correspondence.Correspondence>,
  kind: 'class' | 'property',
): ReadonlyArray<Term.Quad> =>
  Array.map(correspondences, (correspondence) =>
    Term.quad(
      term,
      Term.namedNode(Correspondence.predicate(correspondence, kind)),
      Term.namedNode(correspondence.iri),
    ),
  );

/** The one value `values` all share, if they are not empty and agree. */
const shared = <A>(values: ReadonlyArray<A>, equals: (a: A, b: A) => boolean): Option.Option<A> =>
  Option.filter(Array.head(values), (first) =>
    Array.every(values, (value) => equals(value, first)),
  );

/**
 * The RDFS vocabulary of `encoding`'s ontology, in the namespaces it was made
 * with. Each type is an `rdfs:Class` labelled with its name, an
 * `rdfs:subClassOf` each supertype, and linked to each published class it
 * corresponds to by `owl:equivalentClass`, `rdfs:subClassOf` or
 * `skos:closeMatch`. Each exposed field whose predicate is in the app's
 * vocabulary is an `rdf:Property` labelled with its name, linked to the
 * published properties it corresponds to the same way; its `rdfs:domain` is
 * the type that declares it, unless unrelated types declare it, and a
 * relationship's `rdfs:range` is its range type. A field under a published
 * predicate (a `Resource.property` annotation) is that ontology's to
 * describe, and a sensitive field never reaches a quad (ADR-0013), so neither
 * is published.
 *
 * @example
 * ```ts
 * import { Correspondence, Ontology, Type } from '@thomasfosterau/effect-domain'
 * import { RdfEncoding, Vocabulary } from '@thomasfosterau/effect-rdf-domain'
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
 * const vocabulary = Vocabulary.publish(encoding)
 * // ns:Event a rdfs:Class ; rdfs:label "Event" ; owl:equivalentClass schema:Event .
 * // ns:name a rdf:Property ; rdfs:label "name" ; rdfs:domain ns:Event .
 * ```
 *
 * @since 0.1.0
 * @category constructors
 */
export const publish = <Types extends Type.Any>(
  encoding: RdfEncoding.RdfEncoding<Types>,
): Dataset.Dataset => {
  const { types } = encoding.ontology;
  const classOf = (type: Type.Any) => Term.namedNode(`${encoding.options.vocabulary}${type.name}`);
  const typeOf = (name: string) => Array.findFirst(types, (type) => type.name === name);

  const classQuads = Array.flatMap(types, (type) => {
    const node = classOf(type);
    return [
      Term.quad(node, rdf.type, rdfs.Class),
      Term.quad(node, rdfs.label, Term.literal(type.name)),
      ...Array.map(type.supertypes, (supertype) =>
        Term.quad(node, rdfs.subClassOf, classOf(supertype)),
      ),
      ...correspondenceQuads(node, type.correspondences, 'class'),
    ];
  });

  const declared = Array.flatMap(types, (type): ReadonlyArray<Declared> => {
    const exposed: Schema.Struct.Fields = FieldRole.exposedFields(type);
    return Array.filterMap(Record.toEntries(type.declared), ([name, schema]) =>
      Record.has(exposed, name)
        ? Option.match(
            Option.filter(encoding.predicateOf(type, name), (predicate) =>
              predicate.value.startsWith(encoding.options.vocabulary),
            ),
            {
              onNone: () => Result.failVoid,
              onSome: (predicate) => Result.succeed({ type, name, schema, predicate }),
            },
          )
        : Result.failVoid,
    );
  });
  const sorted = Array.sortWith(declared, (field) => field.predicate.value, Order.String);
  const byPredicate = Array.isReadonlyArrayNonEmpty(sorted)
    ? Array.groupWith(sorted, (left, right) => left.predicate.equals(right.predicate))
    : [];

  const propertyQuads = Array.flatMap(byPredicate, (group) => {
    const [first] = group;
    const node = first.predicate;
    // A type that narrows a field it inherits declares it again; the domain is the most general.
    const declaring = Array.dedupe(Array.map(group, (field) => field.type));
    const roots = Array.filter(declaring, (type) =>
      Array.every(
        declaring,
        (other) => other === type || !Array.contains(type.ancestors, other.name),
      ),
    );
    const domain = roots.length === 1 ? Array.head(roots) : Option.none();
    const ranges = Array.map(group, (field) =>
      Option.map(Relationship.declarationOf(field.schema), (declaration) => declaration.range),
    );
    const range = Array.every(ranges, Option.isSome)
      ? Option.flatMap(
          shared(Array.getSomes(ranges), (left, right) => left === right),
          typeOf,
        )
      : Option.none();
    const correspondences = Array.dedupeWith(
      Array.flatMap(group, (field) => Correspondence.ofField(field.schema)),
      (left: Correspondence.Correspondence, right: Correspondence.Correspondence) =>
        left.strength === right.strength && left.iri === right.iri,
    );
    return [
      Term.quad(node, rdf.type, rdf.Property),
      Term.quad(node, rdfs.label, Term.literal(first.name)),
      ...Array.map(Array.fromOption(domain), (type) => Term.quad(node, rdfs.domain, classOf(type))),
      ...Array.map(Array.fromOption(range), (type) => Term.quad(node, rdfs.range, classOf(type))),
      ...correspondenceQuads(node, correspondences, 'property'),
    ];
  });

  return Dataset.fromIterable([...classQuads, ...propertyQuads]);
};

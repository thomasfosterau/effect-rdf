/**
 * OWL 2 ontologies, and reading them from RDF graphs.
 *
 * @since 0.9.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Function from 'effect/Function';
import * as Schema from 'effect/Schema';
import type * as Dataset from '../Dataset.ts';
import * as Term from '../Term.ts';
import type { Axiom, EntityKind } from './Axiom.ts';
import type { Individual } from './ClassExpression.ts';
import { mapAxiom } from './internal/entities.ts';
import { read } from './internal/reader.ts';

/**
 * A graph uses the OWL vocabulary in a way that has no meaning, or an
 * ontology breaks a restriction OWL 2 DL needs for reasoning to be possible.
 *
 * @since 0.9.0
 * @category errors
 */
export class OntologyError extends Schema.TaggedError<
  OntologyError,
  { readonly brand: unique symbol }
>()('OntologyError', {
  message: Schema.String,
  /** The N-Triples form of the offending node, when known. */
  node: Schema.optional(Schema.String),
}) {}

/**
 * An ontology: a set of axioms.
 *
 * @since 0.9.0
 * @category models
 */
export interface Ontology {
  readonly axioms: ReadonlyArray<Axiom>;
  /**
   * The triples of the graph it was read from that are neither an axiom, part
   * of one, nor an annotation. Nothing is concluded from them.
   */
  readonly ignored: ReadonlyArray<Term.Quad>;
}

/**
 * @since 0.9.0
 * @category constructors
 */
export const make = (axioms: Iterable<Axiom>): Ontology => ({
  axioms: Array.fromIterable(axioms),
  ignored: [],
});

/**
 * Reads the ontology in a graph by the OWL 2 mapping from RDF. Every graph of
 * the dataset is read as one.
 *
 * It accepts more than OWL 2 DL requires: an ontology header and declarations
 * are optional, and an undeclared property is an object or a data property
 * depending on how it is used. `owl:imports` is not followed; merge the
 * imported graphs yourself.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { Ontology, Reasoner } from '@thomasfosterau/effect-rdf/owl'
 * import { Turtle } from '@thomasfosterau/effect-rdf/turtle'
 *
 * const program = Effect.gen(function* () {
 *   const { dataset } = yield* Turtle.parse(`
 *     @prefix : <http://example.org/> .
 *     @prefix owl: <http://www.w3.org/2002/07/owl#> .
 *     :parent owl:inverseOf :child .
 *     :ann :child :bob .
 *   `)
 *   const reasoner = yield* Reasoner.make(yield* Ontology.fromDataset(dataset))
 *   return yield* reasoner.isConsistent // true
 * })
 * ```
 *
 * @since 0.9.0
 * @category constructors
 */
export const fromDataset = (dataset: Dataset.Dataset): Effect.Effect<Ontology, OntologyError> =>
  Effect.suspend(() => {
    const { axioms, ignored, problems } = read(dataset);
    const [problem] = problems;
    return problem === undefined
      ? Effect.succeed({ axioms, ignored })
      : Effect.fail(new OntologyError({ message: problem.message, node: problem.node.key }));
  });

/**
 * Everything an ontology names, without the built-in entities.
 *
 * @since 0.9.0
 * @category models
 */
export interface Signature {
  readonly classes: ReadonlyArray<Term.NamedNode>;
  readonly objectProperties: ReadonlyArray<Term.NamedNode>;
  readonly dataProperties: ReadonlyArray<Term.NamedNode>;
  readonly datatypes: ReadonlyArray<Term.NamedNode>;
  readonly individuals: ReadonlyArray<Individual>;
}

/** Whether an IRI belongs to the RDF, RDFS, OWL or XSD vocabulary. */
const isBuiltIn = (iri: string): boolean =>
  iri.startsWith('http://www.w3.org/') && builtIn.test(iri);

const builtIn =
  /^http:\/\/www\.w3\.org\/(?:2002\/07\/owl|2000\/01\/rdf-schema|1999\/02\/22-rdf-syntax-ns|2001\/XMLSchema)#/;

/**
 * @since 0.9.0
 * @category getters
 */
export const signature = (self: Ontology): Signature => {
  const seen: Record<Exclude<EntityKind, 'AnnotationProperty'>, Map<string, Term.NamedNode>> = {
    Class: new Map(),
    ObjectProperty: new Map(),
    DataProperty: new Map(),
    Datatype: new Map(),
    NamedIndividual: new Map(),
  };
  const individuals = new Map<string, Individual>();
  const note = (kind: keyof typeof seen) => (iri: Term.NamedNode) => {
    if (!isBuiltIn(iri.value)) seen[kind].set(iri.value, iri);
    return iri;
  };
  const visitor = {
    Class: note('Class'),
    ObjectProperty: note('ObjectProperty'),
    DataProperty: note('DataProperty'),
    Datatype: note('Datatype'),
    Individual: (individual: Individual) => {
      individuals.set(individual.key, individual);
      return individual;
    },
    Literal: Function.identity,
  };
  self.axioms.forEach((axiom) => mapAxiom(axiom, visitor));
  return {
    classes: [...seen.Class.values()],
    objectProperties: [...seen.ObjectProperty.values()],
    dataProperties: [...seen.DataProperty.values()],
    datatypes: [...seen.Datatype.values()],
    individuals: [...individuals.values()],
  };
};

/**
 * A quad store whose basic graph patterns are matched under OWL 2 Direct
 * Semantics entailment, as the SPARQL 1.1 Entailment Regimes define it.
 *
 * @since 0.9.0
 */
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Ontology from '../../owl/Ontology.ts';
import * as Reasoner from '../../owl/Reasoner.ts';
import { entailed } from '../internal/entailed.ts';
import * as Store from '../Store.ts';
import { queried } from './internal/names.ts';
import { solve } from './internal/solve.ts';

/**
 * @since 0.9.0
 * @category models
 */
export interface Options extends Reasoner.Options {
  /** How many graphs to keep a reasoner for. Defaults to 16. */
  readonly capacity?: number;
}

/**
 * Wraps a store so that queries over it are answered with what its graphs
 * entail as OWL 2 ontologies, not only with what they state. Each graph that a
 * pattern is matched against is an ontology of its own, and a query fails if
 * it is inconsistent or is not one that OWL 2 DL can reason about.
 *
 * What it answers follows the regime:
 *
 * - A pattern is read as axioms, so it can hold class expressions and be about
 *   classes and properties: `?x a [ owl:onProperty :child ; owl:someValuesFrom :Person ]`.
 * - Variables stand for the names in the ontology, its anonymous individuals
 *   and its literals. Class variables stand for named classes, `owl:Thing` and
 *   `owl:Nothing`, never for a class expression.
 * - A blank node of the query that stands for an individual has to be one of
 *   the ontology's: that one must exist is not enough. Ask for that with a
 *   class expression, as `owl:someValuesFrom` does.
 *
 * Annotations, and triples that OWL gives no meaning, are matched as stated,
 * as is all that a pattern asks when it can't be read as axioms.
 *
 * Updates act on what is stated. Make them through this store: a change made
 * to the wrapped one goes unnoticed.
 *
 * @since 0.9.0
 * @category constructors
 */
export const make = (
  store: Store.QuadStoreShape,
  options: Options = {},
): Effect.Effect<Store.QuadStoreShape> =>
  entailed(store, {
    name: 'OWL entailment',
    capacity: options.capacity ?? 16,
    conclude: Effect.fnUntraced(function* (stated) {
      const reasoner = yield* Reasoner.make(yield* Ontology.fromDataset(stated), options);
      if (!(yield* reasoner.isConsistent))
        return yield* new Ontology.OntologyError({
          message: 'the ontology is inconsistent, so it entails everything',
        });

      return queried(reasoner, stated);
    }),
    solve,
  });

/**
 * Puts OWL entailment over the `QuadStore` in the context.
 *
 * @example
 * ```ts
 * import * as Layer from 'effect/Layer'
 * import { Store } from '@thomasfosterau/effect-rdf/sparql'
 * import { OwlStore } from '@thomasfosterau/effect-rdf/sparql/owl'
 *
 * const layer = OwlStore.layer().pipe(Layer.provide(Store.layerMemory()))
 * ```
 *
 * @since 0.9.0
 * @category layers
 */
export const layer = (
  options: Options = {},
): Layer.Layer<Store.QuadStore, never, Store.QuadStore> =>
  Layer.effect(
    Store.QuadStore,
    Effect.flatMap(Store.QuadStore, (store) => make(store, options)),
  );

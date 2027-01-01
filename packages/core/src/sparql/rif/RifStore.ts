/**
 * A quad store whose basic graph patterns are matched under RIF Core
 * entailment, as the SPARQL 1.1 Entailment Regimes define it.
 *
 * @since 0.9.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Dataset from '../../Dataset.ts';
import * as Combination from '../../rif/Combination.ts';
import { type Document, RifError } from '../../rif/Document.ts';
import { Loader } from '../../rif/Loader.ts';
import * as Reasoner from '../../rif/Reasoner.ts';
import * as Term from '../../Term.ts';
import { entailed } from '../internal/entailed.ts';
import { joinSnapshot, matcherOf } from '../internal/patterns.ts';
import * as Store from '../Store.ts';

/**
 * @since 0.9.0
 * @category models
 */
export interface Options extends Reasoner.Options {
  /** Documents whose rules hold for every graph, whether or not it names them. */
  readonly documents?: ReadonlyArray<Document>;
  /** How many graphs to keep conclusions for. Defaults to 16. */
  readonly capacity?: number;
}

const usedWithProfile = Term.namedNode('http://www.w3.org/2007/rif#usedWithProfile');

/** What a graph says by itself, and what it says of the rules to use with it. */
const split = (stated: Dataset.Dataset) => {
  const uses = Dataset.match(stated, { predicate: usedWithProfile });
  return { uses, graph: Dataset.removeMatches(stated, { predicate: usedWithProfile }) };
};

/**
 * Wraps a store so that queries over it are answered with what its graphs and
 * RIF rules entail together. A graph names its rules with a triple, which a
 * query then doesn't see:
 *
 * ```turtle
 * <http://example.org/rules.rif>
 *   <http://www.w3.org/2007/rif#usedWithProfile>
 *   <http://www.w3.org/ns/entailment/Simple> .
 * ```
 *
 * The `Loader` finds the document, and what it imports. A query fails if a
 * document can't be loaded, or the combination is rejected.
 *
 * A `rif:local` constant, or a list that a rule makes, is a blank node in
 * solutions. A literal that is stated is matched as it is written, not by its
 * value.
 *
 * Updates change what is stated. Make them through this store: a change made
 * to the wrapped store goes unnoticed.
 *
 * @since 0.9.0
 * @category constructors
 */
export const make = (
  store: Store.QuadStoreShape,
  options: Options = {},
): Effect.Effect<Store.QuadStoreShape, never, Loader> =>
  entailed(store, {
    name: 'RIF entailment',
    capacity: options.capacity ?? 16,
    conclude: Effect.fnUntraced(function* (stated) {
      const { uses, graph } = split(stated);
      const profiles = yield* Effect.forEach(
        uses,
        ({ subject, object }) =>
          Term.isNamedNode(subject) && Term.isNamedNode(object)
            ? Effect.succeed({ location: subject.value, profile: object.value })
            : Effect.fail(
                new RifError({
                  message: 'rif:usedWithProfile must relate two IRIs, a document and a profile',
                }),
              ),
        { concurrency: 1 },
      );
      const combination = yield* Combination.load({
        documents: options.documents ?? [],
        locations: profiles.map(({ location }) => location),
        graphs: Array.map(
          Array.isReadonlyArrayNonEmpty(profiles)
            ? Array.dedupe(profiles.map(({ profile }) => profile))
            : [Combination.profiles.Simple],
          // The graph is read once; the others only ask for a stronger regime.
          (profile, index) => ({ profile, dataset: index === 0 ? graph : Dataset.empty }),
        ),
      });
      const { inferred } = yield* Reasoner.make(combination, options);

      return Dataset.union(graph, inferred);
    }),
    solve: (known: Dataset.Dataset, patterns, bindings) =>
      Effect.succeed(
        Array.isReadonlyArrayNonEmpty(patterns)
          ? joinSnapshot(matcherOf(known), Term.defaultGraph, patterns, bindings)
          : [bindings],
      ),
  });

/**
 * Puts RIF entailment over the `QuadStore` in the context.
 *
 * @example
 * ```ts
 * import * as Layer from 'effect/Layer'
 * import { Loader } from '@thomasfosterau/effect-rdf/rif'
 * import { Store } from '@thomasfosterau/effect-rdf/sparql'
 * import { RifStore } from '@thomasfosterau/effect-rdf/sparql/rif'
 *
 * const layer = RifStore.layer().pipe(
 *   Layer.provide([Store.layerMemory(), Loader.layer()]),
 * )
 * ```
 *
 * @since 0.9.0
 * @category layers
 */
export const layer = (
  options: Options = {},
): Layer.Layer<Store.QuadStore, never, Store.QuadStore | Loader> =>
  Layer.effect(
    Store.QuadStore,
    Effect.flatMap(Store.QuadStore, (store) => make(store, options)),
  );

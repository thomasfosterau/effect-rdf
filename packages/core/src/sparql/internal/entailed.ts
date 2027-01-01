/**
 * Stores that answer basic graph patterns with what their graphs entail.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Cache from 'effect/Cache';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Stream from 'effect/Stream';
import * as Dataset from '../../Dataset.ts';
import * as Term from '../../Term.ts';
import type * as Ast from '../Ast.ts';
import type { Bindings } from '../Bindings.ts';
import * as Store from '../Store.ts';

/** The graphs a pattern is matched against, merged. */
type Graphs = 'all' | ReadonlyArray<Term.Graph>;

const graphsOf = ({ dataset, activeGraph }: Store.BasicGraphPatternContext): Graphs => {
  if (Predicate.isTagged(activeGraph, 'NamedGraph')) return [activeGraph.graph];
  if (dataset.defaultGraph === 'union') return 'all';
  return dataset.defaultGraph === 'default' ? [Term.defaultGraph] : dataset.defaultGraph;
};

/**
 * Wraps a store. `conclude` works out what a graph entails, which is kept for
 * the last `capacity` graphs until the store changes, and `solve` answers a
 * pattern with it. Updates change what is stated.
 *
 * @internal
 */
export const entailed = <A, E extends { readonly message: string }, R>(
  store: Store.QuadStoreShape,
  options: {
    /** What an error message starts with. */
    readonly name: string;
    readonly capacity: number;
    readonly conclude: (stated: Dataset.Dataset) => Effect.Effect<A, E, R>;
    readonly solve: (
      entailed: A,
      patterns: ReadonlyArray<Ast.TriplePattern>,
      bindings: Bindings,
    ) => Effect.Effect<Iterable<Bindings>, E>;
  },
): Effect.Effect<Store.QuadStoreShape, never, R> =>
  Effect.gen(function* () {
    const failed = (error: E): Store.StoreError =>
      new Store.StoreError({ message: `${options.name}: ${error.message}`, cause: error });

    const load = (graphs: Graphs) =>
      Effect.gen(function* () {
        const quads = yield* graphs === 'all'
          ? Stream.runCollect(store.match({}))
          : Effect.map(
              Effect.forEach(graphs, (graph) => Stream.runCollect(store.match({ graph })), {
                concurrency: 1,
              }),
              Array.flatten,
            );
        const stated = Dataset.fromIterable(
          quads.map(({ subject, predicate, object }) => Term.quad(subject, predicate, object)),
        );
        return yield* Effect.mapError(options.conclude(stated), failed);
      });

    const conclusions = yield* Cache.make({ lookup: load, capacity: options.capacity });

    /** Forgets what was concluded, whether or not the change was made in full. */
    const changing = <B, F, S>(effect: Effect.Effect<B, F, S>): Effect.Effect<B, F, S> =>
      Effect.ensuring(effect, Cache.invalidateAll(conclusions));

    const { snapshotMatcher: _, query: __, ...rest } = store;
    return {
      ...rest,
      insert: (quads) => changing(store.insert(quads)),
      delete: (quads) => changing(store.delete(quads)),
      createGraph: (graph) => changing(store.createGraph(graph)),
      dropGraph: (graph) => changing(store.dropGraph(graph)),
      clear: (graph) => changing(store.clear(graph)),
      transaction: (effect) => changing(store.transaction(effect)),
      basicGraphPattern: (patterns, context) =>
        Stream.fromIterableEffect(
          Effect.flatMap(Cache.get(conclusions, graphsOf(context)), (known) =>
            Effect.mapError(options.solve(known, patterns, context.bindings), failed),
          ),
        ),
    } satisfies Store.QuadStoreShape;
  });

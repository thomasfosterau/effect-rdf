/**
 * The storage abstraction of the SPARQL engine.
 *
 * A backend implements `QuadStore`: streaming quad pattern matching, named
 * graph management, updates and transactions. Optionally it can
 *
 * - give cardinality estimates (`estimate`) used by the optimizer to order
 *   joins, and
 * - evaluate algebra natively through a `QueryCapability` (e.g. a SQL backend
 *   translating SPARQL algebra to SQL): the engine offers every algebra node
 *   to `QueryCapability.evaluate` top-down before evaluating it generically,
 *   so a backend can take over whole subtrees and fall back to the engine for
 *   anything it does not support.
 *
 * `MemoryStore` is an in-memory implementation based on the core
 * `Dataset`.
 *
 * @since 0.1.0
 */
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Iterable from 'effect/Iterable';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Ref from 'effect/Ref';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import * as Stream from 'effect/Stream';
import * as Dataset from '../Dataset.ts';
import * as Term from '../Term.ts';
import type * as Algebra from './Algebra.ts';
import type * as Ast from './Ast.ts';
import * as StringMap from './internal/stringMap.ts';
import type { Bindings } from './Bindings.ts';

// -----------------------------------------------------------------------------
// Errors and models
// -----------------------------------------------------------------------------

/**
 * A failure of the storage backend.
 *
 * @since 0.1.0
 * @category errors
 */
export class StoreError extends Schema.TaggedError<StoreError, { readonly brand: unique symbol }>()(
  'StoreError',
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/**
 * A quad pattern: `undefined` positions match anything. `graph` may be the
 * default graph.
 *
 * @since 0.1.0
 * @category models
 */
export interface QuadPattern {
  readonly subject?: Term.GroundTerm | undefined;
  readonly predicate?: Term.GroundTerm | undefined;
  readonly object?: Term.GroundTerm | undefined;
  readonly graph?: Term.Graph | undefined;
}

/**
 * The RDF dataset a query is evaluated against.
 *
 * - `defaultGraph`: `'default'` uses the store's default graph, `'union'` the
 *   merge of all graphs (default and named), or an explicit list of graphs
 *   whose merge forms the default graph (`FROM`).
 * - `namedGraphs`: `'all'` uses every named graph of the store, or an
 *   explicit list (`FROM NAMED`).
 *
 * @since 0.1.0
 * @category models
 */
export interface DatasetSpec {
  readonly defaultGraph: 'default' | 'union' | ReadonlyArray<Term.Graph>;
  readonly namedGraphs: 'all' | ReadonlyArray<Term.NamedNode | Term.BlankNode>;
}

/**
 * The graph that patterns are matched against.
 *
 * @since 0.1.0
 * @category models
 */
export type ActiveGraph =
  | { readonly _tag: 'DefaultGraph' }
  | { readonly _tag: 'NamedGraph'; readonly graph: Term.NamedNode | Term.BlankNode };

/**
 * What a `QueryCapability` receives with an algebra node.
 *
 * @since 0.1.0
 * @category models
 */
export interface EvaluationContext {
  readonly dataset: DatasetSpec;
  readonly activeGraph: ActiveGraph;
  /**
   * Evaluates a sub-operator with the generic engine (which offers it to the
   * capability again), so that a backend can handle a node itself while
   * delegating some of its children.
   */
  readonly evaluate: (
    op: Algebra.Operation,
    activeGraph?: ActiveGraph,
  ) => Stream.Stream<Bindings, unknown>;
}

/**
 * Native algebra evaluation offered by a backend.
 *
 * @since 0.1.0
 * @category models
 */
export interface QueryCapability {
  /**
   * Returns `Some(stream)` to evaluate `op` natively, or `None` to let the
   * engine evaluate it (offering its children again).
   */
  readonly evaluate: (
    op: Algebra.Operation,
    context: EvaluationContext,
  ) => Option.Option<Stream.Stream<Bindings, StoreError>>;
}

/**
 * What `QuadStoreShape.basicGraphPattern` receives with the patterns.
 *
 * @since 0.9.0
 * @category models
 */
export interface BasicGraphPatternContext {
  readonly dataset: DatasetSpec;
  readonly activeGraph: ActiveGraph;
  /** The solution to extend: variables it binds are as good as constants. */
  readonly bindings: Bindings;
}

/**
 * The interface implemented by storage backends.
 *
 * @since 0.1.0
 * @category models
 */
export interface QuadStoreShape {
  /** Streams the quads matching a pattern. */
  readonly match: (pattern: QuadPattern) => Stream.Stream<Term.Quad, StoreError>;
  /**
   * An estimate of the number of quads matching a pattern, used by the
   * optimizer to order joins. Should be cheap.
   */
  readonly estimate?: (pattern: QuadPattern) => Effect.Effect<number, StoreError>;
  /** The exact number of quads matching a pattern, if the backend can count cheaply. */
  readonly count?: (pattern: QuadPattern) => Effect.Effect<number, StoreError>;
  /** The named graphs of the store (including empty graphs it tracks). */
  readonly graphs: Stream.Stream<Term.NamedNode | Term.BlankNode, StoreError>;
  /** Whether a named graph exists. */
  readonly hasGraph: (graph: Term.NamedNode | Term.BlankNode) => Effect.Effect<boolean, StoreError>;
  /** Adds quads (duplicates are ignored). */
  readonly insert: (quads: Iterable<Term.Quad>) => Effect.Effect<void, StoreError>;
  /** Removes quads (missing quads are ignored). */
  readonly delete: (quads: Iterable<Term.Quad>) => Effect.Effect<void, StoreError>;
  /** Creates an empty named graph. */
  readonly createGraph: (graph: Term.NamedNode | Term.BlankNode) => Effect.Effect<void, StoreError>;
  /** Removes a named graph and all its quads. */
  readonly dropGraph: (graph: Term.NamedNode | Term.BlankNode) => Effect.Effect<void, StoreError>;
  /** Removes all quads of a graph (the graph itself, if named, is kept). */
  readonly clear: (graph: Term.Graph) => Effect.Effect<void, StoreError>;
  /**
   * Runs an effect atomically: if it fails, all changes made through this
   * store during the effect are rolled back.
   */
  readonly transaction: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | StoreError, R>;
  /** Native algebra evaluation, if supported. */
  readonly query?: QueryCapability;
  /**
   * Matches a whole basic graph pattern in place of the engine, which is what
   * SPARQL lets an entailment regime redefine. The engine uses it for every
   * pattern, steps of property paths and `DESCRIBE` included; `match` stays
   * what the graph states, for updates to act on.
   *
   * Blank nodes of the query come as variables with names that start with
   * `@`. The solutions must extend `context.bindings`, and may leave those
   * variables out.
   *
   * @since 0.9.0
   */
  readonly basicGraphPattern?: (
    patterns: ReadonlyArray<Ast.TriplePattern>,
    context: BasicGraphPatternContext,
  ) => Stream.Stream<Bindings, StoreError>;
  /**
   * Reads one consistent snapshot and matches patterns against it
   * synchronously, if the backend holds its quads in memory. The engine then
   * evaluates a basic graph pattern over a single graph without building a
   * stream per solution. It must match exactly what `match` would, so a
   * wrapper that replaces `match` must replace or drop this too.
   *
   * @since 0.6.0
   */
  readonly snapshotMatcher?:
    | Effect.Effect<(pattern: QuadPattern) => Iterable<Term.Quad>, StoreError>
    | undefined;
}

/**
 * The quad store service used by the SPARQL engine.
 *
 * @since 0.1.0
 * @category services
 */
export class QuadStore extends Context.Service<QuadStore, QuadStoreShape>()(
  '@thomasfosterau/effect-rdf/sparql/QuadStore',
) {}

// -----------------------------------------------------------------------------
// In-memory store
// -----------------------------------------------------------------------------

interface MemoryState {
  readonly dataset: Dataset.Dataset;
  /** Explicitly created (possibly empty) named graphs, by key. */
  readonly graphs: ReadonlyMap<string, Term.NamedNode | Term.BlankNode>;
}

const InTransaction = Context.Reference<boolean>(
  '@thomasfosterau/effect-rdf/sparql/Store/InTransaction',
  {
    defaultValue: () => false,
  },
);

/** The dataset pattern of a quad pattern; `None` if no quad can match it (a literal subject, …). */
const toDatasetPattern = (pattern: QuadPattern): Option.Option<Dataset.Pattern> => {
  const { subject, predicate, object, graph } = pattern;
  if (predicate !== undefined && !Term.isNamedNode(predicate)) return Option.none();
  if (subject !== undefined && Term.isLiteral(subject)) return Option.none();
  if (graph !== undefined && !Term.isGraph(graph)) return Option.none();
  const out: { -readonly [K in keyof Dataset.Pattern]: Dataset.Pattern[K] } = {};
  if (subject !== undefined) out.subject = subject;
  if (predicate !== undefined) out.predicate = predicate;
  if (object !== undefined) out.object = object;
  if (graph !== undefined) out.graph = graph;
  return Option.some(out);
};

/**
 * Builds an in-memory `QuadStore` backed by an immutable core `Dataset`.
 *
 * @since 0.1.0
 * @category constructors
 */
export const makeMemory = (
  initial: Dataset.Dataset = Dataset.empty,
): Effect.Effect<QuadStoreShape & { readonly snapshot: Effect.Effect<Dataset.Dataset> }> =>
  Effect.gen(function* () {
    const state = yield* Ref.make<MemoryState>({ dataset: initial, graphs: StringMap.empty() });
    const lock = Semaphore.makeUnsafe(1);

    const write = <A>(transform: (s: MemoryState) => readonly [A, MemoryState]) =>
      Effect.flatMap(Effect.service(InTransaction), (inTx) => {
        const run = Ref.modify(state, transform);
        return inTx ? run : lock.withPermits(1)(run);
      });

    const namedGraphs = (
      memoryState: MemoryState,
    ): ReadonlyArray<Term.NamedNode | Term.BlankNode> => {
      const out = StringMap.copy(memoryState.graphs);
      Iterable.forEach(Dataset.graphs(memoryState.dataset), (graph) => {
        if (!Term.isDefaultGraph(graph) && !out.has(graph.key)) out.set(graph.key, graph);
      });
      return Array.from(out.values());
    };

    const sizeBy =
      (size: (dataset: Dataset.Dataset, pattern: Dataset.Pattern) => number) =>
      (pattern: QuadPattern) =>
        Effect.map(Ref.get(state), (memoryState) => {
          const datasetPattern = toDatasetPattern(pattern);
          return Option.isNone(datasetPattern)
            ? 0
            : size(memoryState.dataset, datasetPattern.value);
        });

    const store: QuadStoreShape & { readonly snapshot: Effect.Effect<Dataset.Dataset> } = {
      snapshot: Effect.map(Ref.get(state), (memoryState) => memoryState.dataset),
      match: (pattern) =>
        Stream.suspend(() => {
          const datasetPattern = toDatasetPattern(pattern);
          if (Option.isNone(datasetPattern)) return Stream.empty;
          // Lazily, in chunks, so `LIMIT` and `ASK` stop early.
          return Stream.unwrap(
            Effect.map(Ref.get(state), (memoryState) =>
              Stream.fromIterable(Dataset.matchLazy(memoryState.dataset, datasetPattern.value), {
                chunkSize: 1024,
              }),
            ),
          );
        }),
      snapshotMatcher: Effect.map(
        Ref.get(state),
        (memoryState) =>
          (pattern: QuadPattern): Iterable<Term.Quad> => {
            const datasetPattern = toDatasetPattern(pattern);
            return Option.isNone(datasetPattern)
              ? []
              : Dataset.matchLazy(memoryState.dataset, datasetPattern.value);
          },
      ),
      // From the index sizes alone: `count` scans when two positions are selective.
      estimate: sizeBy(Dataset.estimate),
      count: sizeBy(Dataset.count),
      graphs: Stream.fromIterableEffect(Effect.map(Ref.get(state), namedGraphs)),
      hasGraph: (graph) =>
        Effect.map(
          Ref.get(state),
          (memoryState) =>
            memoryState.graphs.has(graph.key) ||
            Dataset.estimate(memoryState.dataset, { graph }) > 0,
        ),
      insert: (quads) =>
        write((memoryState) => [
          undefined,
          { ...memoryState, dataset: Dataset.addAll(memoryState.dataset, quads) },
        ]),
      delete: (quads) =>
        write((memoryState) => [
          undefined,
          {
            ...memoryState,
            dataset: Dataset.mutate(memoryState.dataset, (builder) =>
              Iterable.forEach(quads, (quad) => builder.remove(quad)),
            ),
          },
        ]),
      createGraph: (graph) =>
        write((memoryState) => {
          const graphs = StringMap.copy(memoryState.graphs);
          graphs.set(graph.key, graph);
          return [undefined, { ...memoryState, graphs }];
        }),
      dropGraph: (graph) =>
        write((memoryState) => {
          const graphs = StringMap.copy(memoryState.graphs);
          graphs.delete(graph.key);
          return [
            undefined,
            { graphs, dataset: Dataset.removeMatches(memoryState.dataset, { graph }) },
          ];
        }),
      clear: (graph) =>
        write((memoryState) => [
          undefined,
          { ...memoryState, dataset: Dataset.removeMatches(memoryState.dataset, { graph }) },
        ]),
      transaction: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.flatMap(Effect.service(InTransaction), (inTx) => {
          if (inTx) return effect;
          return lock.withPermits(1)(
            Effect.flatMap(Ref.get(state), (before) =>
              effect.pipe(
                Effect.provideService(InTransaction, true),
                Effect.onError(() => Ref.set(state, before)),
              ),
            ),
          );
        }),
    };
    return store;
  });

/**
 * A layer providing an in-memory `QuadStore`, optionally pre-loaded with a
 * dataset.
 *
 * @since 0.1.0
 * @category layers
 */
export const layerMemory = (initial: Dataset.Dataset = Dataset.empty): Layer.Layer<QuadStore> =>
  Layer.effect(QuadStore, makeMemory(initial));

/**
 * Collects all quads of a store into a `Dataset`.
 *
 * @since 0.1.0
 * @category utils
 */
export const toDataset = (store: QuadStoreShape): Effect.Effect<Dataset.Dataset, StoreError> =>
  Effect.map(Stream.runCollect(store.match({})), (quads) => Dataset.fromIterable(quads));

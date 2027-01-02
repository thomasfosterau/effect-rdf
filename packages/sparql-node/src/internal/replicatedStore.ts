/**
 * The in-memory store, which also tells its replicas what each transaction
 * changed. They get the quads that were written, not the update's text:
 * running it again would make other blank nodes, `UUID()`s and `NOW()`s.
 */
import * as Array from 'effect/Array';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Semaphore from 'effect/Semaphore';
import type * as Dataset from '@thomasfosterau/effect-rdf/Dataset';
import * as Store from '@thomasfosterau/effect-rdf/sparql/Store';
import * as Changes from './changes.ts';

/** A replica: receives each later batch of changes, in the order they were committed. */
export type Listener = (bytes: Uint8Array) => void;

export interface ReplicatedStore {
  readonly store: Store.QuadStoreShape;
  /**
   * Starts a replica from the store as it is now (as changes to an empty one),
   * with no commit between that snapshot and the first change it hears of.
   */
  readonly attach: <A extends { readonly listener: Listener }>(
    start: (snapshot: Uint8Array) => A,
  ) => Effect.Effect<A>;
  readonly detach: (listener: Listener) => void;
}

/** The changes of the transaction the fiber is in. */
const Pending = Context.Reference<Option.Option<Array<Changes.Change>>>(
  '@thomasfosterau/effect-sparql-node/ReplicatedStore/Pending',
  { defaultValue: () => Option.none() },
);

/** Applies changes to a store. */
export const apply = (
  store: Store.QuadStoreShape,
  changes: ReadonlyArray<Changes.Change>,
): Effect.Effect<void, Store.StoreError> =>
  Effect.forEach(
    changes,
    Match.type<Changes.Change>().pipe(
      Match.tag('Insert', ({ quads }) => store.insert(quads)),
      Match.tag('Delete', ({ quads }) => store.delete(quads)),
      Match.tag('Create', ({ graph }) => store.createGraph(graph)),
      Match.tag('Drop', ({ graph }) => store.dropGraph(graph)),
      Match.tag('Clear', ({ graph }) => store.clear(graph)),
      Match.exhaustive,
    ),
    { concurrency: 1, discard: true },
  );

export const make = (data?: Dataset.Dataset): Effect.Effect<ReplicatedStore> =>
  Effect.gen(function* () {
    const memory = yield* Store.makeMemory(data);
    const lock = yield* Semaphore.make(1);
    let listeners: ReadonlyArray<Listener> = [];
    // Graphs that exist without quads, which `memory.snapshot` leaves out.
    let created = HashMap.empty<string, Changes.NamedGraph>();

    /** What the replicas are to be told of a transaction, if anything. */
    const encode = (changes: ReadonlyArray<Changes.Change>) =>
      Array.isReadonlyArrayEmpty(listeners) || Array.isReadonlyArrayEmpty(changes)
        ? Option.none()
        : Option.some(Changes.encode(changes));

    const publish = (
      changes: ReadonlyArray<Changes.Change>,
      encoded: Option.Option<Uint8Array>,
    ) => {
      changes.forEach((change) => {
        if (Predicate.isTagged(change, 'Create')) {
          created = HashMap.set(created, change.graph.key, change.graph);
        }
        if (Predicate.isTagged(change, 'Drop')) {
          created = HashMap.remove(created, change.graph.key);
        }
      });
      Option.map(encoded, (bytes) => listeners.forEach((listener) => listener(bytes)));
    };

    const transaction = <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | Store.StoreError, R> =>
      Effect.flatMap(Effect.service(Pending), (outer) => {
        if (Option.isSome(outer)) return effect;
        const changes: Array<Changes.Change> = [];
        // Once `effect` is done, nothing may come between the commit and its publication: a
        // replica would miss the change for good. Encoding can fail, so it comes before.
        return lock.withPermits(1)(
          Effect.uninterruptibleMask((restore) =>
            memory
              .transaction(
                restore(Effect.provideService(effect, Pending, Option.some(changes))).pipe(
                  Effect.map((value) => ({ value, encoded: encode(changes) })),
                ),
              )
              .pipe(
                Effect.map(({ value, encoded }) => {
                  publish(changes, encoded);
                  return value;
                }),
              ),
          ),
        );
      });

    // A write outside a transaction is one of its own.
    const write = (change: Changes.Change) =>
      transaction(
        Effect.flatMap(Effect.service(Pending), (pending) =>
          apply(memory, [change]).pipe(
            Effect.tap(() =>
              Effect.sync(() => Option.map(pending, (changes) => changes.push(change))),
            ),
            Effect.uninterruptible,
          ),
        ),
      );

    return {
      store: {
        ...memory,
        insert: (quads) => write({ _tag: 'Insert', quads: Array.fromIterable(quads) }),
        delete: (quads) => write({ _tag: 'Delete', quads: Array.fromIterable(quads) }),
        createGraph: (graph) => write({ _tag: 'Create', graph }),
        dropGraph: (graph) => write({ _tag: 'Drop', graph }),
        clear: (graph) => write({ _tag: 'Clear', graph }),
        transaction,
      },
      attach: (start) =>
        lock.withPermits(1)(
          Effect.map(memory.snapshot, (dataset) => {
            const replica = start(
              Changes.encode([
                { _tag: 'Insert', quads: Array.fromIterable(dataset) },
                ...Array.map(HashMap.toValues(created), (graph): Changes.Change => ({
                  _tag: 'Create',
                  graph,
                })),
              ]),
            );
            listeners = [...listeners, replica.listener];
            return replica;
          }),
        ),
      detach: (listener) => {
        listeners = listeners.filter((other) => other !== listener);
      },
    };
  });

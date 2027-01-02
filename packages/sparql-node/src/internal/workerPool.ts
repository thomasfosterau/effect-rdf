/**
 * Runs the SPARQL endpoint's queries on worker threads, each with a copy of an
 * in-memory store. The main thread keeps the store that updates are applied
 * to, and every worker hears of each commit before the update is answered;
 * as a port delivers in order, a query sent after that answer sees the update.
 *
 * `node:worker_threads` rather than `effect/workers`, whose `Worker` buffers
 * messages until the thread has started and flushes them from a fiber, so a
 * commit could overtake an earlier one.
 */
import * as Array from 'effect/Array';
import * as Cause from 'effect/Cause';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Queue from 'effect/Queue';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';
import { Worker } from 'node:worker_threads';
import {
  type FromWorker,
  type QueryRequest,
  type ToWorker,
  type WorkerConfig,
} from './messages.ts';
import type { Listener, ReplicatedStore } from './replicatedStore.ts';

/** A query that a worker could not answer, or that no worker could take. */
export class WorkerFailure extends Schema.TaggedError<
  WorkerFailure,
  { readonly brand: unique symbol }
>()('WorkerFailure', { message: Schema.String, status: Schema.Literals([500, 503]) }) {}

/** A query a worker is answering. */
interface Exchange {
  readonly response: Deferred.Deferred<HttpServerResponse.HttpServerResponse, WorkerFailure>;
  readonly body: Queue.Queue<Uint8Array, WorkerFailure | Cause.Done>;
}

interface Replica {
  readonly worker: Worker;
  readonly listener: Listener;
  readonly exchanges: MutableHashMap.MutableHashMap<number, Exchange>;
  readonly ready: Deferred.Deferred<void>;
  /** Why the thread ended. */
  readonly exited: Deferred.Deferred<string>;
  /** When it last took a query, as that query's id. */
  latest: number;
}

export interface WorkerPool {
  /**
   * Answers a request on the worker with the fewest queries. When the scope
   * closes before the response is complete, the worker stops the query.
   */
  readonly handle: (
    request: QueryRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, WorkerFailure, Scope.Scope>;
  /** The running workers, and how many queries each is answering. */
  readonly workers: () => ReadonlyArray<{ readonly worker: Worker; readonly queries: number }>;
}

// `worker.ts` among the sources, `worker.mjs` in the build.
const workerUrl = () =>
  new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.mjs', import.meta.url);

const send = (worker: Worker, message: ToWorker) => worker.postMessage(message);

const failed = (message: string) => new WorkerFailure({ message, status: 500 });

/** Ends a query's response with a failure: its head if that is still to come, or its body. */
const abort = (exchange: Exchange, failure: WorkerFailure) => {
  Deferred.doneUnsafe(exchange.response, Effect.fail(failure));
  Queue.failCauseUnsafe(exchange.body, Cause.fail(failure));
};

/** The body of a response, chunk by chunk, telling the worker when it may send more. */
const bodyOf = (replica: Replica, id: number, { body }: Exchange) =>
  Stream.fromQueue(body).pipe(
    Stream.tap(() => Effect.sync(() => send(replica.worker, { _tag: 'Taken', id }))),
  );

type AboutQuery = Exclude<FromWorker, { readonly _tag: 'Ready' }>;

/** Hands a worker's message to the query it is about, unless that was cancelled meanwhile. */
const deliver = (replica: Replica, message: AboutQuery, exchange: Exchange) => {
  const { id } = message;
  const respond = (response: HttpServerResponse.HttpServerResponse) =>
    Deferred.doneUnsafe(exchange.response, Effect.succeed(response));
  Match.value(message).pipe(
    Match.tag('Response', ({ status, headers, body }) => {
      MutableHashMap.remove(replica.exchanges, id);
      respond(HttpServerResponse.uint8Array(body, { status, headers }));
    }),
    Match.tag('Head', ({ status, headers }) => {
      respond(HttpServerResponse.stream(bodyOf(replica, id, exchange), { status, headers }));
    }),
    Match.tag('Chunk', ({ bytes }) => {
      Queue.offerUnsafe(exchange.body, bytes);
    }),
    Match.tag('End', () => {
      MutableHashMap.remove(replica.exchanges, id);
      Queue.endUnsafe(exchange.body);
    }),
    Match.tag('Failed', ({ message: reason }) => {
      MutableHashMap.remove(replica.exchanges, id);
      abort(exchange, failed(reason));
    }),
    Match.exhaustive,
  );
};

const receive = (replica: Replica, message: FromWorker) =>
  Match.value(message).pipe(
    Match.tag('Ready', () => {
      Deferred.doneUnsafe(replica.ready, Effect.void);
    }),
    Match.orElse((about) => {
      Option.map(MutableHashMap.get(replica.exchanges, about.id), (exchange) =>
        deliver(replica, about, exchange),
      );
    }),
  );

const startReplica = (config: WorkerConfig, snapshot: Uint8Array): Replica => {
  const worker = new Worker(workerUrl(), { workerData: config });
  const replica: Replica = {
    worker,
    listener: (bytes) => send(worker, { _tag: 'Changes', bytes }),
    exchanges: MutableHashMap.empty(),
    ready: Deferred.makeUnsafe(),
    exited: Deferred.makeUnsafe(),
    latest: -1,
  };
  replica.listener(snapshot);
  let reason = Option.none<string>();
  worker.on('message', (message: FromWorker) => receive(replica, message));
  worker.on('error', (error) => {
    reason = Option.some(String(error));
  });
  worker.on('exit', (code) => {
    Deferred.doneUnsafe(
      replica.exited,
      Effect.succeed(Option.getOrElse(reason, () => `exit code ${code}`)),
    );
  });
  return replica;
};

const byLoad = Order.combine(
  Order.mapInput(Order.Number, (replica: Replica) => MutableHashMap.size(replica.exchanges)),
  Order.mapInput(Order.Number, (replica: Replica) => replica.latest),
);

const isReady = (replica: Replica) => Deferred.isDoneUnsafe(replica.ready);

/** The least busy worker; one that is still starting only when none is ready. */
const pick = (all: ReadonlyArray<Replica>): Option.Option<Replica> => {
  const ready = all.filter(isReady);
  const candidates = Array.isReadonlyArrayNonEmpty(ready) ? ready : all;
  return Array.isReadonlyArrayNonEmpty(candidates)
    ? Option.some(Array.min(candidates, byLoad))
    : Option.none();
};

/** How long to wait before starting a worker again, after `failures` that never got ready. */
const backoff = (failures: number) =>
  Duration.min(Duration.millis(100 * 2 ** Math.min(failures, 10)), Duration.seconds(30));

/**
 * Starts the workers and waits until each holds the store. A worker that ends
 * later fails the queries it was answering and is replaced.
 */
export const make = (
  size: number,
  config: WorkerConfig,
  store: ReplicatedStore,
): Effect.Effect<WorkerPool, WorkerFailure, Scope.Scope> =>
  Effect.gen(function* () {
    let replicas: ReadonlyArray<Replica> = [];
    let nextId = 0;

    yield* Effect.addFinalizer(() =>
      Effect.forEach(
        replicas,
        ({ worker }) =>
          Effect.ignore(
            Effect.tryPromise({
              try: () => worker.terminate(),
              catch: (error) => failed(`A SPARQL worker did not stop: ${String(error)}`),
            }),
          ),
        { concurrency: 'unbounded', discard: true },
      ),
    );

    const start = store.attach((snapshot) => {
      const replica = startReplica(config, snapshot);
      replicas = [...replicas, replica];
      return replica;
    });

    /** Waits for a worker to end, and fails what it was doing. */
    const ended = (replica: Replica) =>
      Effect.map(Deferred.await(replica.exited), (reason) => {
        store.detach(replica.listener);
        replicas = replicas.filter((other) => other !== replica);
        const failure = failed('The worker answering the query stopped');
        MutableHashMap.forEach(replica.exchanges, (exchange) => abort(exchange, failure));
        MutableHashMap.clear(replica.exchanges);
        return reason;
      });

    /** Replaces a worker whenever it ends; `failures` counts those in a row that never got ready. */
    const keep = (replica: Replica, failures: number): Effect.Effect<never> =>
      Effect.gen(function* () {
        const reason = yield* ended(replica);
        yield* Effect.logError(`A SPARQL worker stopped and is being replaced: ${reason}`);
        const inARow = isReady(replica) ? 0 : failures + 1;
        if (inARow > 0) yield* Effect.sleep(backoff(inARow));
        const next = yield* start;

        return yield* keep(next, inARow);
      });

    const first = yield* Effect.all(Array.replicate(start, size), { concurrency: 1 });
    yield* Effect.forEach(
      first,
      (replica) =>
        Effect.raceFirst(
          Deferred.await(replica.ready),
          Effect.flatMap(Deferred.await(replica.exited), (reason) =>
            Effect.fail(failed(`A SPARQL worker did not start: ${reason}`)),
          ),
        ),
      { concurrency: 'unbounded', discard: true },
    );
    yield* Effect.forEach(first, (replica) => Effect.forkScoped(keep(replica, 0)), {
      concurrency: 1,
      discard: true,
    });

    const begin = (request: QueryRequest) =>
      Effect.gen(function* () {
        const body = yield* Queue.unbounded<Uint8Array, WorkerFailure | Cause.Done>();
        // Nothing may yield from here on: the worker picked could end meanwhile.
        const picked = pick(replicas);
        if (Option.isNone(picked)) {
          return yield* new WorkerFailure({
            message: 'No worker is running; try again shortly',
            status: 503,
          });
        }
        const replica = picked.value;
        const id = nextId++;
        const exchange: Exchange = { response: Deferred.makeUnsafe(), body };
        replica.latest = id;
        MutableHashMap.set(replica.exchanges, id, exchange);
        send(replica.worker, { _tag: 'Request', id, request });

        return { replica, id, exchange };
      });

    return {
      handle: (request) =>
        Effect.acquireRelease(begin(request), ({ replica, id }) =>
          Effect.sync(() => {
            if (!MutableHashMap.has(replica.exchanges, id)) return;
            MutableHashMap.remove(replica.exchanges, id);
            send(replica.worker, { _tag: 'Cancel', id });
          }),
        ).pipe(Effect.flatMap(({ exchange }) => Deferred.await(exchange.response))),
      workers: () =>
        Array.map(replicas, ({ worker, exchanges }) => ({
          worker,
          queries: MutableHashMap.size(exchanges),
        })),
    };
  });

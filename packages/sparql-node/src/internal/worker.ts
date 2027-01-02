/**
 * A worker thread of the pool: a copy of the store, and the SPARQL endpoint
 * over it. Started by `workerPool.ts`, which holds the other end of the port.
 */
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import type * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Match from 'effect/Match';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Semaphore from 'effect/Semaphore';
import * as Stream from 'effect/Stream';
import * as HttpServerRequest from 'effect/http/HttpServerRequest';
import { parentPort, workerData } from 'node:worker_threads';
import * as Engine from '@thomasfosterau/effect-rdf/sparql/Engine';
import * as ServerFormats from '@thomasfosterau/effect-rdf/sparql/ServerFormats';
import * as SparqlServer from '@thomasfosterau/effect-rdf/sparql/SparqlServer';
import * as Store from '@thomasfosterau/effect-rdf/sparql/Store';
import * as Changes from './changes.ts';
import {
  type FromWorker,
  type QueryRequest,
  type ToWorker,
  type WorkerConfig,
  window,
} from './messages.ts';
import { apply } from './replicatedStore.ts';

interface Running {
  readonly fiber: Fiber.Fiber<void>;
  /** How many more chunks may be sent before the server has taken some. */
  readonly permits: Semaphore.Semaphore;
}

const post = (message: FromWorker, transfer: Array<ArrayBuffer> = []) =>
  parentPort?.postMessage(message, transfer);

/** What moves bytes rather than copying them, unless others share the buffer (a slice of Node's pool). */
const moved = ({ buffer, byteLength }: Uint8Array): Array<ArrayBuffer> =>
  buffer instanceof ArrayBuffer && byteLength === buffer.byteLength ? [buffer] : [];

// What `workerPool.ts` starts this file with.
const config: WorkerConfig = workerData;
const store = Effect.runSync(Store.makeMemory());
const runtime = ManagedRuntime.make(
  Engine.layer(config.engine).pipe(
    Layer.provideMerge(Layer.succeed(Store.QuadStore, store)),
    Layer.merge(ServerFormats.layer),
  ),
);
const handler = SparqlServer.sparqlHandler(config.options);
const running = MutableHashMap.empty<number, Running>();

const answer = (id: number, request: QueryRequest, permits: Semaphore.Semaphore) =>
  Effect.gen(function* () {
    const { method, url, headers, body: text } = request;
    const source = new Request(url, { method, headers, ...(text !== '' && { body: text }) });
    const response = yield* Effect.provideService(
      handler,
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromWeb(source),
    );
    const head = { id, status: response.status, headers: { ...response.headers } };
    const { body } = response;
    if (!Predicate.isTagged(body, 'Stream')) {
      const bytes = Predicate.isTagged(body, 'Uint8Array') ? body.body : new Uint8Array();
      return post({ _tag: 'Response', ...head, body: bytes });
    }
    post({ _tag: 'Head', ...head });
    yield* Stream.runForEach(Stream.orDie(body.stream), (bytes) =>
      Effect.andThen(
        Semaphore.take(permits, 1),
        Effect.sync(() => post({ _tag: 'Chunk', id, bytes }, moved(bytes))),
      ),
    );

    return post({ _tag: 'End', id });
  });

const start = (id: number, request: QueryRequest) => {
  const permits = Semaphore.makeUnsafe(window);
  const fiber = runtime.runFork(Effect.scoped(answer(id, request, permits)));
  MutableHashMap.set(running, id, { fiber, permits });
  fiber.addObserver((exit) => {
    MutableHashMap.remove(running, id);
    if (Exit.isFailure(exit)) post({ _tag: 'Failed', id, message: Cause.pretty(exit.cause) });
  });
};

let loaded = false;

const receive = Match.type<ToWorker>().pipe(
  // Applied before the next message is looked at, so a later query sees it.
  Match.tag('Changes', ({ bytes }) => {
    Effect.runSync(store.transaction(apply(store, Changes.decode(bytes))));
    if (!loaded) post({ _tag: 'Ready' });
    loaded = true;
  }),
  Match.tag('Request', ({ id, request }) => start(id, request)),
  Match.tag('Taken', ({ id }) => {
    Option.map(MutableHashMap.get(running, id), ({ permits }) =>
      Effect.runSync(Semaphore.release(permits, 1)),
    );
  }),
  Match.tag('Cancel', ({ id }) => {
    Option.map(MutableHashMap.get(running, id), ({ fiber }) => fiber.interruptUnsafe());
  }),
  Match.exhaustive,
);

parentPort?.on('message', receive);

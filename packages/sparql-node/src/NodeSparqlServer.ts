/**
 * The SPARQL 1.1 Protocol and Graph Store HTTP Protocol server of
 * `@thomasfosterau/effect-rdf/sparql` (`SparqlServer`) on a Node
 * `node:http` server, through `@effect/platform-node`'s `NodeHttpServer`.
 *
 * `SparqlServer` itself is platform-neutral (`handler`, `layerRoutes`,
 * `layerServe`); this module adds the listening socket.
 *
 * @since 0.1.0
 */
import { createServer } from 'node:http';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as HttpRouter from 'effect/http/HttpRouter';
import type * as HttpServer from 'effect/http/HttpServer';
import * as HttpServerError from 'effect/http/HttpServerError';
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer';
import type * as Dataset from '@thomasfosterau/effect-rdf/Dataset';
import * as Engine from '@thomasfosterau/effect-rdf/sparql/Engine';
import * as Options from '@thomasfosterau/effect-rdf/sparql/Options';
import * as SparqlServer from '@thomasfosterau/effect-rdf/sparql/SparqlServer';
import * as ServerFormats from '@thomasfosterau/effect-rdf/sparql/ServerFormats';
import * as Store from '@thomasfosterau/effect-rdf/sparql/Store';
import { dispatch } from './internal/dispatch.ts';
import type { WorkerConfig } from './internal/messages.ts';
import * as ReplicatedStore from './internal/replicatedStore.ts';
import * as WorkerPool from './internal/workerPool.ts';

/**
 * Options of the Node server.
 *
 * @since 0.1.0
 * @category models
 */
export interface ServeOptions extends Options.Options {
  /** The port to listen on (`0` for an ephemeral port). */
  readonly port: number;
  /** The host to bind (default: all interfaces). */
  readonly host?: string;
}

/**
 * A Node HTTP server serving the SPARQL endpoint and graph store.
 *
 * @since 0.1.0
 * @category layers
 */
export const layer = (
  options: ServeOptions,
): Layer.Layer<HttpServer.HttpServer, HttpServerError.ServeError, SparqlServer.Requirements> => {
  const { port, host, ...rest } = options;
  // SAFETY: providing the Node HTTP server leaves `HttpServer` and `SparqlServer.Requirements`; the cast
  // restates the layer type.
  return SparqlServer.layerServe(rest).pipe(
    Layer.provideMerge(
      NodeHttpServer.layer(createServer, host === undefined ? { port } : { port, host }),
    ),
  );
};

/**
 * Options of the in-memory Node server.
 *
 * @since 0.10.0
 * @category models
 */
export interface MemoryServeOptions extends ServeOptions {
  /** The data to start with (default: none). */
  readonly data?: Dataset.Dataset;
  readonly engine?: Engine.EngineOptions;
  /**
   * Evaluate queries on this many worker threads, so that heavy ones run in
   * parallel and don't hold up the rest (default `0`: on the main thread).
   *
   * Each worker holds a copy of the data. Updates run on the main thread and
   * are copied to every worker before they are answered, so a query sent
   * after that answer sees them. Queries that use `engine.functions` or
   * `engine.service` run on the main thread, as functions can't be sent to a
   * worker.
   */
  readonly workers?: number;
}

/**
 * A Node server over an in-memory store.
 *
 * @since 0.1.0
 * @category layers
 */
export const layerMemory = (
  options: MemoryServeOptions,
): Layer.Layer<HttpServer.HttpServer, HttpServerError.ServeError> => {
  const { data, engine, workers = 0, ...rest } = options;
  const unionDefaultGraph = rest.unionDefaultGraph ?? engine?.unionDefaultGraph;
  const serve: ServeOptions = {
    ...rest,
    ...(unionDefaultGraph !== undefined && { unionDefaultGraph }),
    federation: rest.federation ?? engine?.service !== undefined,
  };
  return workers > 0
    ? layerPool(serve, workers, engine, data)
    : layer(serve).pipe(Layer.provide(SparqlServer.layerMemoryServices(data, engine)));
};

const layerPool = (
  { port, host, ...options }: ServeOptions,
  workers: number,
  engine: Engine.EngineOptions = {},
  data?: Dataset.Dataset,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const replicated = yield* ReplicatedStore.make(data);
      const resolved = Options.resolve(options);
      const pool = yield* WorkerPool.make(
        Math.ceil(workers),
        workerConfig(options, resolved, engine),
        replicated,
      ).pipe(Effect.mapError((cause) => new HttpServerError.ServeError({ cause })));
      const queries = HttpRouter.middleware(dispatch(pool, resolved, engine));

      return HttpRouter.serve(
        SparqlServer.layerRoutes({ ...options, logging: false }).pipe(Layer.provide(queries.layer)),
        { disableLogger: options.logging === false },
      ).pipe(
        Layer.provide(
          Layer.mergeAll(Engine.layer(engine), ServerFormats.layer).pipe(
            Layer.provideMerge(Layer.succeed(Store.QuadStore, replicated.store)),
          ),
        ),
        Layer.provideMerge(
          NodeHttpServer.layer(createServer, host === undefined ? { port } : { port, host }),
        ),
      );
    }),
  );

/** What a worker needs of the options, without what can't be cloned (a `Duration`, a function). */
const workerConfig = (
  options: Options.Options,
  { queryTimeout }: Options.Resolved,
  { unionDefaultGraph, baseIri, optimize }: Engine.EngineOptions,
): WorkerConfig => {
  const { queryTimeout: _query, updateTimeout: _update, ...rest } = options;
  return {
    options: {
      ...rest,
      logging: false,
      ...Option.match(queryTimeout, {
        onNone: () => ({}),
        onSome: (duration) => ({ queryTimeout: Duration.toMillis(duration) }),
      }),
    },
    engine: {
      ...(unionDefaultGraph !== undefined && { unionDefaultGraph }),
      ...(baseIri !== undefined && { baseIri }),
      ...(optimize !== undefined && { optimize }),
    },
  };
};

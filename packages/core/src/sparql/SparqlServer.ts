/**
 * A SPARQL 1.1 Protocol and Graph Store HTTP Protocol server built on
 * `effect/http`.
 *
 * The server needs the `SparqlEngine` and `QuadStore` services (`Engine`,
 * `Store`) and the core `Serialization.Formats`
 * service (see `ServerFormats.layer` for the defaults). It is available as
 *
 * - `handler(options)`: a plain HTTP app (`Effect` of a response, given the
 *   `HttpServerRequest`) that routes the endpoint paths itself;
 * - `layerRoutes(options)`: routes registered on an `HttpRouter`, to mount
 *   into your own server;
 * - `layerServe(options)`: the routes served on the `HttpServer` from the
 *   context, whatever platform provides it.
 *
 * Everything here is platform-neutral. A complete Node HTTP server (and the
 * `effect-sparql-server` command) is `NodeSparqlServer` in
 * `@thomasfosterau/effect-sparql-node`.
 *
 * @since 0.1.0
 */
import * as Match from 'effect/Match';
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import * as Headers from 'effect/http/Headers';
import * as HttpMiddleware from 'effect/http/HttpMiddleware';
import * as HttpRouter from 'effect/http/HttpRouter';
import type * as HttpServer from 'effect/http/HttpServer';
import * as HttpServerRequest from 'effect/http/HttpServerRequest';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';
import type * as Dataset from '../Dataset.ts';
import * as PrefixMap from '../PrefixMap.ts';
import * as Serialization from '../Serialization.ts';
import type * as Ast from './Ast.ts';
import * as Engine from './Engine.ts';
import * as Parser from './Parser.ts';
import * as Results from './Results.ts';
import * as Store from './Store.ts';
import * as ProtocolErrors from './ProtocolErrors.ts';
import * as ServerFormats from './ServerFormats.ts';
import * as GraphStore from './GraphStore.ts';
import { compress } from './internal/compress.ts';
import { prefetch, QueryTimeout } from './internal/prefetch.ts';
import * as Options from './Options.ts';
import * as Protocol from './Protocol.ts';
import * as ServiceDescription from './ServiceDescription.ts';

/**
 * The services a server needs.
 *
 * @since 0.1.0
 * @category models
 */
export type Requirements = Engine.SparqlEngine | Store.QuadStore | Serialization.Formats;

// -----------------------------------------------------------------------------
// Error mapping
// -----------------------------------------------------------------------------

const formatParseError = (e: Parser.SparqlParseError): string =>
  `Syntax error at line ${e.line}, column ${e.column}: ${e.message}`;

const fromEngineError = (
  failure: Engine.SparqlError | QueryTimeout,
): ProtocolErrors.ProtocolError => {
  return Match.value(failure).pipe(
    Match.tag('SparqlParseError', (e) => ProtocolErrors.badRequest(formatParseError(e))),
    Match.tag('UpdateError', (e) => ProtocolErrors.badRequest(e.message)),
    Match.tag('EvaluationError', (e) => ProtocolErrors.internal(e.message)),
    Match.tag('StoreError', (e) => ProtocolErrors.internal(e.message)),
    Match.tag('QueryTimeout', () => ProtocolErrors.timeout('The request exceeded the time limit')),
    Match.exhaustive,
  );
};

const withTimeout = <A, E>(
  effect: Effect.Effect<A, E>,
  timeout: Options.Resolved['queryTimeout'],
): Effect.Effect<A, E | QueryTimeout> =>
  Option.match(timeout, {
    onNone: () => effect,
    onSome: (duration) =>
      Effect.timeoutOrElse(effect, {
        duration,
        orElse: () => Effect.fail(new QueryTimeout()),
      }),
  });

const charsetUtf8 = (mediaType: string) => `${mediaType}; charset=utf-8`;

// -----------------------------------------------------------------------------
// Query
// -----------------------------------------------------------------------------

const isGraphForm = (q: Ast.Query) =>
  Predicate.isTagged(q, 'Construct') || Predicate.isTagged(q, 'Describe');

const runQuery = Effect.fn('SparqlServer.query')(function* (
  options: Options.Resolved,
  operation: Extract<Protocol.Operation, { _tag: 'Query' }>,
  baseIri: string,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const engine = yield* Engine.SparqlEngine;
  const formats = yield* Serialization.Formats;
  const accept = request.headers['accept'];
  yield* Effect.annotateCurrentSpan({ 'sparql.query': operation.query });
  yield* Effect.logDebug('SPARQL query').pipe(Effect.annotateLogs({ query: operation.query }));

  const parsed = yield* Parser.parseQuery(operation.query, { baseIri }).pipe(
    Effect.mapError((e) => ProtocolErrors.badRequest(formatParseError(e))),
  );
  // The protocol dataset overrides FROM / FROM NAMED.
  const query: Ast.Query = Option.isSome(operation.dataset)
    ? { ...parsed, dataset: undefined }
    : parsed;
  const requestOptions: Engine.RequestOptions = {
    baseIri,
    ...Option.match(operation.dataset, { onNone: () => ({}), onSome: (dataset) => ({ dataset }) }),
  };

  if (isGraphForm(query)) {
    const negotiated = ServerFormats.negotiateSerializer(formats, accept);
    if (Option.isNone(negotiated)) {
      return yield* ProtocolErrors.notAcceptable(
        accept ?? '',
        ServerFormats.serializerMediaTypes(formats),
      );
    }
    const serializer = negotiated.value;
    const constructed = Effect.flatMap(engine.construct(query, requestOptions), (s) =>
      prefetch(
        Option.match(options.maxResults, { onNone: () => s, onSome: (n) => Stream.take(s, n) }),
        options.queryTimeout,
      ),
    );
    const quads = yield* Effect.mapError(
      withTimeout(constructed, options.queryTimeout),
      fromEngineError,
    );
    const body = serializer.serializeStream(quads, {
      prefixes: PrefixMap.make(options.prefixes),
    });
    return HttpServerResponse.stream(Stream.encodeText(body), {
      contentType: charsetUtf8(serializer.format.mediaType),
    });
  }

  const codec = Results.negotiate(accept);
  if (Option.isNone(codec)) {
    return yield* ProtocolErrors.notAcceptable(
      accept ?? '',
      Results.codecs.flatMap((c) => c.format.mediaTypes),
    );
  }
  const evaluated = Effect.flatMap(
    engine.query(query, requestOptions),
    (
      r,
    ): Effect.Effect<
      Option.Option<Results.SelectResult<Engine.SparqlError | QueryTimeout> | Results.AskResult>,
      Engine.SparqlError | QueryTimeout
    > => {
      if (Predicate.isTagged(r, 'Ask')) return Effect.succeedSome(r);
      if (!Predicate.isTagged(r, 'Select')) return Effect.succeedNone;
      const bindings = Option.match(options.maxResults, {
        onNone: () => r.bindings,
        onSome: (n) => Stream.take(r.bindings, n),
      });
      return Effect.map(prefetch(bindings, options.queryTimeout), (b) =>
        Option.some({ ...r, bindings: b }),
      );
    },
  );
  const result = yield* Effect.mapError(
    withTimeout(evaluated, options.queryTimeout),
    fromEngineError,
  );
  if (Option.isNone(result)) return yield* ProtocolErrors.internal('Unexpected graph result');
  const body = codec.value.serialize(result.value);
  return HttpServerResponse.stream(Stream.encodeText(body), {
    contentType: charsetUtf8(codec.value.format.mediaType),
  });
});

// -----------------------------------------------------------------------------
// Update
// -----------------------------------------------------------------------------

const declaresDataset = (op: Ast.UpdateOperation): boolean =>
  Predicate.isTagged(op, 'Modify') && (op.using !== undefined || op.with !== undefined);

const runUpdate = Effect.fn('SparqlServer.update')(function* (
  options: Options.Resolved,
  operation: Extract<Protocol.Operation, { _tag: 'Update' }>,
  baseIri: string,
) {
  const engine = yield* Engine.SparqlEngine;
  yield* Effect.annotateCurrentSpan({ 'sparql.update': operation.update });
  yield* Effect.logDebug('SPARQL update').pipe(Effect.annotateLogs({ update: operation.update }));
  if (options.readOnly) {
    return yield* ProtocolErrors.forbidden('This endpoint is read-only');
  }
  const update = yield* Parser.parseUpdate(operation.update, { baseIri }).pipe(
    Effect.mapError((e) => ProtocolErrors.badRequest(formatParseError(e))),
  );
  if (Option.isSome(operation.using) && update.operations.some(declaresDataset)) {
    return yield* ProtocolErrors.badRequest(
      'using-graph-uri / using-named-graph-uri cannot be combined with USING, USING NAMED or WITH',
    );
  }
  yield* Effect.mapError(
    withTimeout(
      engine.update(update, {
        baseIri,
        ...Option.match(operation.using, {
          onNone: () => ({}),
          onSome: (dataset) => ({ dataset }),
        }),
      }),
      options.updateTimeout,
    ),
    fromEngineError,
  );
  return HttpServerResponse.empty({ status: 204 });
});

// -----------------------------------------------------------------------------
// Service description
// -----------------------------------------------------------------------------

const serviceDescription = Effect.fn('SparqlServer.serviceDescription')(function* (
  options: Options.Resolved,
  url: URL,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const store = yield* Store.QuadStore;
  const formats = yield* Serialization.Formats;
  const accept = request.headers['accept'];
  const negotiated = ServerFormats.negotiateSerializer(formats, accept);
  if (Option.isNone(negotiated)) {
    return yield* ProtocolErrors.notAcceptable(
      accept ?? '',
      ServerFormats.serializerMediaTypes(formats),
    );
  }
  const serializer = negotiated.value;
  const graphs = yield* Stream.runCollect(Stream.take(store.graphs, 1000)).pipe(
    Effect.mapError((e) => ProtocolErrors.internal(e.message)),
  );
  const endpoint = new URL(options.path, url).href;
  const quads = ServiceDescription.describe({
    endpoint,
    updateEndpoint: options.readOnly
      ? Option.none()
      : Option.some(new URL(options.updatePath, url).href),
    formats,
    unionDefaultGraph: options.unionDefaultGraph,
    federation: options.federation,
    namedGraphs: graphs.filter((g) => Predicate.isTagged(g, 'NamedNode')),
  });
  const text = yield* serializer
    .serialize(quads, {
      prefixes: PrefixMap.make({ sd: ServiceDescription.SD, ...options.prefixes }),
    })
    .pipe(Effect.mapError((e) => ProtocolErrors.internal(e.message)));
  const contentType = charsetUtf8(serializer.format.mediaType);
  return request.method === 'HEAD'
    ? HttpServerResponse.empty({ status: 200, headers: { 'content-type': contentType } })
    : HttpServerResponse.text(text, { contentType });
});

// -----------------------------------------------------------------------------
// Endpoint
// -----------------------------------------------------------------------------

const endpoint = (options: Options.Resolved, kind: Protocol.EndpointKind) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = Options.requestUrl(request, options);
    const base = new URL(url.href);
    base.search = '';
    const baseIri = Option.getOrElse(options.baseIri, () => base.href);
    const decoded = yield* Protocol.decode(request, kind, baseIri);
    return yield* Match.value(decoded).pipe(
      Match.tag('Query', (operation) => runQuery(options, operation, baseIri)),
      Match.tag('Update', (operation) =>
        Options.isCrossOriginWrite(request, options)
          ? Effect.fail(ProtocolErrors.forbidden('Cross-origin updates are refused'))
          : runUpdate(options, operation, baseIri),
      ),
      Match.tag('ServiceDescription', () =>
        Effect.gen(function* () {
          if (!options.serviceDescription) {
            return yield* ProtocolErrors.badRequest("Missing 'query' parameter");
          }
          return yield* serviceDescription(options, url);
        }),
      ),
      Match.exhaustive,
    );
  });

// -----------------------------------------------------------------------------
// CORS
// -----------------------------------------------------------------------------

const corsHeaders = (
  cors: Options.CorsOptions,
  request: HttpServerRequest.HttpServerRequest,
  preflight: boolean,
) => {
  const headers: Record<string, string> = {};
  const origin = request.headers['origin'];
  const allowed = cors.allowedOrigins;
  if (allowed === undefined || Arr.isReadonlyArrayEmpty(allowed)) {
    headers['access-control-allow-origin'] = '*';
  } else if (origin !== undefined && allowed.includes(origin)) {
    headers['access-control-allow-origin'] = origin;
    headers['vary'] = 'Origin';
  } else {
    headers['vary'] = 'Origin';
  }
  if (cors.credentials === true) headers['access-control-allow-credentials'] = 'true';
  if (cors.exposedHeaders !== undefined && Arr.isReadonlyArrayNonEmpty(cors.exposedHeaders)) {
    headers['access-control-expose-headers'] = cors.exposedHeaders.join(', ');
  }
  if (preflight) {
    headers['access-control-allow-methods'] = 'GET, HEAD, POST, PUT, DELETE, OPTIONS';
    const requested = request.headers['access-control-request-headers'];
    if (cors.allowedHeaders !== undefined && Arr.isReadonlyArrayNonEmpty(cors.allowedHeaders)) {
      headers['access-control-allow-headers'] = cors.allowedHeaders.join(', ');
    } else if (requested !== undefined) {
      headers['access-control-allow-headers'] = requested;
    }
    if (cors.maxAge !== undefined) headers['access-control-max-age'] = String(cors.maxAge);
  }
  return headers;
};

const withCors =
  (options: Options.Resolved) =>
  <E, R>(
    app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ): Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    R | HttpServerRequest.HttpServerRequest
  > => {
    if (Option.isNone(options.cors)) return app;
    const cors = options.cors.value;
    return Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
      request.method === 'OPTIONS'
        ? Effect.succeed(
            HttpServerResponse.empty({ status: 204, headers: corsHeaders(cors, request, true) }),
          )
        : Effect.map(app, (response) =>
            HttpServerResponse.setHeaders(
              response,
              Headers.fromInput(corsHeaders(cors, request, false)),
            ),
          ),
    );
  };

// -----------------------------------------------------------------------------
// Handlers
// -----------------------------------------------------------------------------

const recover = <R>(
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, ProtocolErrors.ProtocolError, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  Effect.catchTag(app, 'ProtocolError', (e) =>
    Effect.as(
      e.status >= 500
        ? Effect.logError('SPARQL request failed', e.message)
        : Effect.logDebug('SPARQL request rejected', e.status, e.message),
      ProtocolErrors.toResponse(e),
    ),
  );

const finish =
  (options: Options.Resolved) =>
  <R>(
    app: Effect.Effect<HttpServerResponse.HttpServerResponse, ProtocolErrors.ProtocolError, R>,
  ): Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    R | HttpServerRequest.HttpServerRequest
  > => {
    const cors = withCors(options)(recover(app));
    const handled = options.compress
      ? Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
          Effect.map(cors, (response) => compress(response, request.headers['accept-encoding'])),
        )
      : cors;
    return options.logging ? HttpMiddleware.logger(handled) : handled;
  };

/**
 * The SPARQL endpoint (query, update and service description) as an HTTP
 * app.
 *
 * @since 0.1.0
 * @category handlers
 */
export const sparqlHandler = (
  options?: Options.Options,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest | Requirements
> => {
  const resolved = Options.resolve(options);
  return endpointFor(resolved, resolved.path);
};

const endpointFor = (resolved: Options.Resolved, path: string) =>
  finish(resolved)(
    endpoint(resolved, {
      query: path === resolved.path,
      update: path === resolved.updatePath,
    }),
  );

/**
 * The Graph Store Protocol endpoint as an HTTP app.
 *
 * @since 0.1.0
 * @category handlers
 */
export const graphStoreHandler = (
  options?: Options.Options,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest | Store.QuadStore | Serialization.Formats
> => {
  const resolved = Options.resolve(options);
  return finish(resolved)(
    GraphStore.handle(
      resolved,
      Option.getOrElse(resolved.graphStorePath, () => '/' as const),
    ),
  );
};

/**
 * The whole server as one HTTP app: routes requests to the SPARQL endpoint(s)
 * and the graph store by path, and answers `404` otherwise.
 *
 * @since 0.1.0
 * @category handlers
 */
export const handler = (
  options?: Options.Options,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest | Requirements
> => {
  const resolved = Options.resolve(options);
  const query = endpointFor(resolved, resolved.path);
  const update =
    resolved.updatePath === resolved.path ? query : endpointFor(resolved, resolved.updatePath);
  const gsp = Option.map(resolved.graphStorePath, (root) => ({
    root,
    app: finish(resolved)(GraphStore.handle(resolved, root)),
  }));
  const notFound = finish(resolved)(Effect.fail(ProtocolErrors.notFound('Not found')));
  return Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
    const path = Options.requestPath(request.url);
    if (path === resolved.path) return query;
    if (path === resolved.updatePath) return update;
    if (Option.isSome(gsp) && (path === gsp.value.root || path.startsWith(`${gsp.value.root}/`))) {
      return gsp.value.app;
    }
    return notFound;
  });
};

/**
 * Registers the server's routes on the `HttpRouter`: the SPARQL endpoint(s),
 * the graph store root and everything below it (direct graph
 * identification).
 *
 * @since 0.1.0
 * @category layers
 */
export const layerRoutes = (
  options?: Options.Options,
): Layer.Layer<
  never,
  never,
  HttpRouter.HttpRouter | HttpRouter.Request.From<'Requires', Requirements>
> => {
  const resolved = Options.resolve(options);
  return HttpRouter.use((router) =>
    Effect.gen(function* () {
      yield* router.add('*', resolved.path, endpointFor(resolved, resolved.path));
      if (resolved.updatePath !== resolved.path) {
        yield* router.add('*', resolved.updatePath, endpointFor(resolved, resolved.updatePath));
      }
      if (Option.isSome(resolved.graphStorePath)) {
        const root = resolved.graphStorePath.value;
        const gsp = finish(resolved)(GraphStore.handle(resolved, root));
        // `/path/*` also matches `/path` itself.
        yield* router.add('*', `${root}/*`, gsp);
      }
    }),
  );
};

/**
 * Serves the routes with `HttpRouter.serve` on an `HttpServer` from the
 * context (logging requests unless `logging: false`).
 *
 * @since 0.1.0
 * @category layers
 */
// SAFETY: the routes' own requirements are `Requirements`; the cast restates them without the
// router internals.
export const layerServe = (
  options?: Options.Options,
): Layer.Layer<never, never, HttpServer.HttpServer | Requirements> =>
  HttpRouter.serve(layerRoutes({ ...options, logging: false }), {
    disableLogger: options?.logging === false,
  });

/**
 * The services of an in-memory server: the engine over an in-memory store
 * (optionally pre-loaded) and the default formats.
 *
 * @since 0.1.0
 * @category layers
 */
export const layerMemoryServices = (
  data?: Dataset.Dataset,
  engineOptions?: Engine.EngineOptions,
): Layer.Layer<Requirements> =>
  Layer.mergeAll(
    Engine.layer(engineOptions).pipe(Layer.provideMerge(Store.layerMemory(data))),
    ServerFormats.layer,
  );

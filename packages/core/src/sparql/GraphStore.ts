/**
 * The SPARQL 1.1 Graph Store HTTP Protocol: `GET`, `HEAD`, `PUT`, `POST` and
 * `DELETE` on graphs identified indirectly (`?default`, `?graph=<iri>`) or
 * directly (the request URL is the graph IRI), and `POST` to the graph store
 * itself to create a new graph (`201 Created` with its IRI in `Location`).
 *
 * Request bodies are parsed with the `Serialization.Formats` parser for their
 * `Content-Type` (`multipart/form-data` bodies are parsed part by part);
 * responses are serialised with the negotiated serializer.
 *
 * @since 0.1.0
 */
import * as Match from 'effect/Match';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import * as HttpServerRequest from 'effect/http/HttpServerRequest';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';
import * as Iri from '../Iri.ts';
import * as PrefixMap from '../PrefixMap.ts';
import * as Serialization from '../Serialization.ts';
import * as Term from '../Term.ts';
import * as Store from './Store.ts';
import * as ProtocolErrors from './ProtocolErrors.ts';
import { encodeBody } from './internal/encodeBody.ts';
import * as Negotiate from './internal/negotiate.ts';
import * as Options from './Options.ts';
import * as Protocol from './Protocol.ts';

/**
 * The graph a Graph Store request operates on.
 *
 * @since 0.1.0
 * @category models
 */
export type Target =
  | { readonly _tag: 'Default' }
  | { readonly _tag: 'Named'; readonly graph: Term.NamedNode }
  /** The graph store itself (a `POST` creates a new graph). */
  | { readonly _tag: 'Store' };

/**
 * Determines the target graph of a request to the graph store whose root URL
 * is `root`.
 *
 * @since 0.1.0
 * @category decoding
 */
export const target = (
  url: URL,
  root: string,
): Effect.Effect<Target, ProtocolErrors.ProtocolError> => {
  const params = Protocol.searchParams(url.href);
  const graphs = params.getAll('graph');
  const isDefault = params.has('default');
  if (isDefault && Array.isReadonlyArrayNonEmpty(graphs)) {
    return Effect.fail(
      ProtocolErrors.badRequest("A request cannot have both 'default' and 'graph'"),
    );
  }
  if (graphs.length > 1)
    return Effect.fail(ProtocolErrors.badRequest("Exactly one 'graph' is allowed"));
  if (isDefault) return Effect.succeed({ _tag: 'Default' });
  const graph = graphs[0];
  if (graph !== undefined) {
    const iri = Iri.resolve(graph, url.href);
    if (!Iri.isAbsolute(iri) || /[\s<>"{}|^`\\]/.test(iri)) {
      return Effect.fail(ProtocolErrors.badRequest(`Invalid graph IRI: ${graph}`));
    }
    return Effect.succeed({ _tag: 'Named', graph: Term.namedNode(iri) });
  }
  const direct = new URL(url.href);
  direct.search = '';
  direct.hash = '';
  const rootUrl = new URL(root, url);
  if (Options.requestPath(direct.pathname) === Options.requestPath(rootUrl.pathname)) {
    return Effect.succeed({ _tag: 'Store' });
  }
  return Effect.succeed({ _tag: 'Named', graph: Term.namedNode(direct.href) });
};

const graphOf = (value: Target): Term.Graph =>
  Predicate.isTagged(value, 'Named') ? value.graph : Term.defaultGraph;

const describeTarget = (value: Target): string =>
  Predicate.isTagged(value, 'Named') ? `<${value.graph.value}>` : 'the default graph';

const storeError = (error: Store.StoreError) => ProtocolErrors.internal(error.message);

const exists = (store: Store.QuadStoreShape, value: Target) =>
  Predicate.isTagged(value, 'Named')
    ? Effect.mapError(store.hasGraph(value.graph), storeError)
    : Effect.succeed(true);

const charsetUtf8 = (mediaType: string) => `${mediaType}; charset=utf-8`;

const parseDocument = (
  formats: Serialization.Formats['Service'],
  contentType: string,
  text: string,
  baseIri: string,
): Effect.Effect<ReadonlyArray<Term.Quad>, ProtocolErrors.ProtocolError> => {
  const parsed = Protocol.parseContentType(contentType);
  if (Option.isNone(parsed)) {
    return Effect.fail(ProtocolErrors.unsupportedMediaType('Missing Content-Type'));
  }
  const ct = parsed.value;
  if (Protocol.isNonUtf8(ct)) {
    return Effect.fail(
      ProtocolErrors.unsupportedMediaType(`Unsupported charset '${ct.parameters['charset']}'`),
    );
  }
  const parser = Serialization.parserFor(formats, ct.mediaType);
  if (Option.isNone(parser)) {
    return Effect.fail(
      ProtocolErrors.unsupportedMediaType(
        `Unsupported Content-Type '${ct.mediaType}'; supported: ${formats.parsers.map((part) => part.format.mediaType).join(', ')}`,
      ),
    );
  }
  return parser.value.parse(text, { baseIri }).pipe(
    Effect.map((parseResult) => globalThis.Array.from(parseResult.dataset)),
    Effect.mapError((error) => ProtocolErrors.badRequest(Serialization.formatError(error))),
  );
};

const partContentType = (
  formats: Serialization.Formats['Service'],
  contentType: string,
  name: string,
): string => {
  const ct = Protocol.parseContentType(contentType);
  if (
    Option.exists(ct, (current) =>
      Option.isSome(Serialization.parserFor(formats, current.mediaType)),
    )
  ) {
    return contentType;
  }
  const dot = name.lastIndexOf('.');
  if (dot >= 0) {
    const parser = Serialization.parserForExtension(formats, name.slice(dot + 1));
    if (Option.isSome(parser)) return parser.value.format.mediaType;
  }
  return contentType;
};

const readQuads = (
  request: HttpServerRequest.HttpServerRequest,
  formats: Serialization.Formats['Service'],
  baseIri: string,
): Effect.Effect<ReadonlyArray<Term.Quad>, ProtocolErrors.ProtocolError> =>
  Effect.gen(function* () {
    const contentType = request.headers['content-type'];
    const ct = Protocol.parseContentType(contentType);
    if (Option.exists(ct, (current) => current.mediaType === 'multipart/form-data')) {
      const parts = yield* Stream.runCollect(request.multipartStream).pipe(
        Effect.mapError((error) =>
          ProtocolErrors.badRequest(`Invalid multipart body: ${error.message}`),
        ),
      );
      const perPart = yield* Effect.forEach(
        parts,
        Effect.fnUntraced(function* (part) {
          if (Predicate.isTagged(part, 'Field')) {
            if (part.value.trim() === '') return [];
            return yield* parseDocument(
              formats,
              partContentType(formats, part.contentType, part.key),
              part.value,
              baseIri,
            );
          }
          if (Predicate.isTagged(part, 'File')) {
            const bytes = yield* part.contentEffect.pipe(
              Effect.mapError((error) =>
                ProtocolErrors.badRequest(`Invalid multipart body: ${error.message}`),
              ),
            );
            return yield* parseDocument(
              formats,
              partContentType(formats, part.contentType, part.name),
              new TextDecoder().decode(bytes),
              baseIri,
            );
          }

          return [];
        }),
        { concurrency: 1 },
      );
      return perPart.flat();
    }
    const text = yield* Effect.mapError(request.text, (error) =>
      ProtocolErrors.badRequest(`Could not read the request body: ${error.message}`),
    );
    if (contentType === undefined && text.trim() === '') return [];
    return yield* parseDocument(formats, contentType ?? '', text, baseIri);
  });

const intoGraph = (quads: ReadonlyArray<Term.Quad>, graph: Term.Graph): Array<Term.Quad> =>
  quads.map((quad) => new Term.Quad(quad.subject, quad.predicate, quad.object, graph));

/**
 * Handles a Graph Store Protocol request. `root` is the path of the graph
 * store.
 *
 * @since 0.1.0
 * @category handlers
 */
export const handle = (
  options: Options.Resolved,
  root: string,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  ProtocolErrors.ProtocolError,
  HttpServerRequest.HttpServerRequest | Store.QuadStore | Serialization.Formats
> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const store = yield* Store.QuadStore;
    const formats = yield* Serialization.Formats;
    const url = Options.requestUrl(request, options);
    const targetResult = yield* target(url, root);
    const method = request.method;
    const isWrite = method === 'PUT' || method === 'POST' || method === 'DELETE';
    const allowed = options.readOnly
      ? ['GET', 'HEAD', 'OPTIONS']
      : Predicate.isTagged(targetResult, 'Store')
        ? ['POST', 'OPTIONS']
        : ['GET', 'HEAD', 'PUT', 'POST', 'DELETE', 'OPTIONS'];
    if (options.readOnly && isWrite) {
      return yield* ProtocolErrors.methodNotAllowed(method, allowed);
    }
    if (isWrite && Options.isCrossOriginWrite(request, options)) {
      return yield* ProtocolErrors.forbidden('Cross-origin graph store writes are refused');
    }
    yield* Effect.annotateCurrentSpan({ 'sparql.graph': describeTarget(targetResult) });

    // Runs a write in one transaction and answers 204 if the graph existed, 201 if it is new.
    const commit = (write: Effect.Effect<void, Store.StoreError>, existed: boolean) =>
      store
        .transaction(write)
        .pipe(
          Effect.mapError(storeError),
          Effect.as(HttpServerResponse.empty({ status: existed ? 204 : 201 })),
        );
    return yield* Match.value(method).pipe(
      Match.when(Match.is('GET', 'HEAD'), () =>
        Effect.gen(function* () {
          if (Predicate.isTagged(targetResult, 'Store')) {
            return yield* ProtocolErrors.badRequest(
              "Identify a graph with '?default', '?graph=<iri>' or a URL below the graph store",
            );
          }
          if (!(yield* exists(store, targetResult))) {
            return yield* ProtocolErrors.notFound(`No such graph: ${describeTarget(targetResult)}`);
          }
          const accept = request.headers['accept'];
          const serializer = yield* Negotiate.serializerFor(formats, accept);

          const headers = { 'content-type': charsetUtf8(serializer.format.mediaType) };
          if (method === 'HEAD') return HttpServerResponse.empty({ status: 200, headers });
          const quads = Stream.map(
            store.match({ graph: graphOf(targetResult) }),
            (quad) => new Term.Quad(quad.subject, quad.predicate, quad.object, Term.defaultGraph),
          );
          const body = serializer.serializeStream(quads, {
            prefixes: PrefixMap.make(options.prefixes),
          });
          return HttpServerResponse.stream(encodeBody(body), {
            status: 200,
            headers,
            contentType: charsetUtf8(serializer.format.mediaType),
          });
        }),
      ),
      Match.when('PUT', () =>
        Effect.gen(function* () {
          if (Predicate.isTagged(targetResult, 'Store'))
            return yield* ProtocolErrors.methodNotAllowed(method, allowed);
          const base = Predicate.isTagged(targetResult, 'Named')
            ? targetResult.graph.value
            : url.href;
          const quads = yield* readQuads(request, formats, base);
          const existed = Predicate.isTagged(targetResult, 'Named')
            ? yield* exists(store, targetResult)
            : true;
          return yield* commit(
            Effect.gen(function* () {
              if (Predicate.isTagged(targetResult, 'Named')) {
                yield* store.dropGraph(targetResult.graph);
                yield* store.createGraph(targetResult.graph);
              } else {
                yield* store.clear(Term.defaultGraph);
              }
              yield* store.insert(intoGraph(quads, graphOf(targetResult)));
            }),
            existed,
          );
        }),
      ),
      Match.when('POST', () =>
        Effect.gen(function* () {
          if (Predicate.isTagged(targetResult, 'Store')) {
            const id = globalThis.crypto.randomUUID();
            const rootUrl = new URL(root, url);
            const graph = Term.namedNode(`${rootUrl.href.replace(/\/$/, '')}/${id}`);
            const quads = yield* readQuads(request, formats, graph.value);
            yield* store
              .transaction(
                Effect.andThen(store.createGraph(graph), store.insert(intoGraph(quads, graph))),
              )
              .pipe(Effect.mapError(storeError));
            return HttpServerResponse.empty({ status: 201, headers: { location: graph.value } });
          }
          const base = Predicate.isTagged(targetResult, 'Named')
            ? targetResult.graph.value
            : url.href;
          const quads = yield* readQuads(request, formats, base);
          const existed = yield* exists(store, targetResult);
          return yield* commit(
            Effect.gen(function* () {
              if (Predicate.isTagged(targetResult, 'Named') && !existed)
                yield* store.createGraph(targetResult.graph);
              yield* store.insert(intoGraph(quads, graphOf(targetResult)));
            }),
            existed,
          );
        }),
      ),
      Match.when('DELETE', () =>
        Effect.gen(function* () {
          if (Predicate.isTagged(targetResult, 'Store'))
            return yield* ProtocolErrors.methodNotAllowed(method, allowed);
          if (!Predicate.isTagged(targetResult, 'Named')) {
            yield* Effect.mapError(store.clear(Term.defaultGraph), storeError);
            return HttpServerResponse.empty({ status: 204 });
          }
          if (!(yield* exists(store, targetResult))) {
            return yield* ProtocolErrors.notFound(`No such graph: ${describeTarget(targetResult)}`);
          }
          yield* Effect.mapError(store.dropGraph(targetResult.graph), storeError);

          return HttpServerResponse.empty({ status: 204 });
        }),
      ),
      Match.orElse(() => ProtocolErrors.methodNotAllowed(method, allowed)),
    );
  }).pipe(Effect.withSpan('SparqlServer.graphStore'));

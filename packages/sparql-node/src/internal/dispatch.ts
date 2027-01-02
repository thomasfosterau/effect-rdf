/** Which requests to the SPARQL endpoint the worker pool answers. */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import type * as Scope from 'effect/Scope';
import * as HttpServerRequest from 'effect/http/HttpServerRequest';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';
import * as Term from '@thomasfosterau/effect-rdf/Term';
import type * as Ast from '@thomasfosterau/effect-rdf/sparql/Ast';
import type * as Engine from '@thomasfosterau/effect-rdf/sparql/Engine';
import * as Options from '@thomasfosterau/effect-rdf/sparql/Options';
import * as Parser from '@thomasfosterau/effect-rdf/sparql/Parser';
import * as Protocol from '@thomasfosterau/effect-rdf/sparql/Protocol';
import type { WorkerPool } from './workerPool.ts';

interface Query {
  readonly text: string;
  readonly body: string;
}

const fromParams = (params: ReadonlyArray<URLSearchParams>, body: string): Option.Option<Query> =>
  params.some((some) => some.has('update'))
    ? Option.none()
    : Option.map(
        Option.firstSomeOf(params.map((some) => Option.fromNullOr(some.get('query')))),
        (text) => ({ text, body }),
      );

/** The query of a request, if it holds one (and no update). */
const queryOf = (
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<Option.Option<Query>> => {
  const params = Protocol.searchParams(request.url);
  if (request.method === 'GET' || request.method === 'HEAD') {
    return Effect.succeed(fromParams([params], ''));
  }
  if (request.method !== 'POST') return Effect.succeedNone;
  // A body that can't be read is left to the endpoint, which reads it again and says why.
  const text = Effect.option(request.text);
  return Option.match(Protocol.parseContentType(request.headers['content-type']), {
    onNone: () => Effect.succeedNone,
    onSome: ({ mediaType }) =>
      Match.value(mediaType).pipe(
        Match.when(Protocol.SPARQL_QUERY, () =>
          Effect.map(
            text,
            Option.map((body) => ({ text: body, body })),
          ),
        ),
        Match.when(Protocol.FORM, () =>
          Effect.map(
            text,
            Option.flatMap((body) => fromParams([params, new URLSearchParams(body)], body)),
          ),
        ),
        Match.orElse(() => Effect.succeedNone),
      ),
  });
};

/** Whether a query's syntax tree has a `SERVICE` or calls one of the engine's functions. */
const needsMainThread = (query: Ast.Query, { service, functions }: Engine.EngineOptions) => {
  const isOurs = Predicate.or(
    Predicate.and(() => service !== undefined, Predicate.isTagged('Service')),
    Predicate.and(
      Predicate.isTagged('FunctionCall'),
      (call) =>
        Predicate.hasProperty(call, 'function') &&
        Term.isNamedNode(call.function) &&
        functions?.has(call.function.value) === true,
    ),
  );
  const visit: Predicate.Predicate<unknown> = (node) =>
    Array.isArray(node)
      ? node.some(visit)
      : Predicate.isObject(node) && (isOurs(node) || Record.values(node).some(visit));
  return visit(query);
};

/**
 * Sends queries to the pool and everything else (updates, the service
 * description, the graph store) to `endpoint`. So do queries that use the
 * engine's own functions or `SERVICE` handler, which exist on this thread only.
 */
export const dispatch =
  (pool: WorkerPool, options: Options.Resolved, engine: Engine.EngineOptions) =>
  <E, R>(
    endpoint: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ): Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    R | HttpServerRequest.HttpServerRequest | Scope.Scope
  > => {
    const local =
      engine.service === undefined &&
      (engine.functions === undefined || engine.functions.size === 0)
        ? () => Effect.succeed(false)
        : (text: string, baseIri: string) =>
            Parser.parseQuery(text, { baseIri }).pipe(
              Effect.map((query) => needsMainThread(query, engine)),
              // A syntax error is the worker's to report.
              Effect.orElseSucceed(() => false),
            );
    return Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (Options.requestPath(request.url) !== options.path) return yield* endpoint;
      const query = yield* queryOf(request);
      if (Option.isNone(query)) return yield* endpoint;
      const url = Options.requestUrl(request, options);
      // The endpoint's URL, as it is for the endpoint itself.
      const baseIri = Option.getOrElse(options.baseIri, () => new URL(url.pathname, url).href);
      if (yield* local(query.value.text, baseIri)) return yield* endpoint;
      const { method, headers } = request;
      return yield* pool
        .handle({ method, url: url.href, headers: { ...headers }, body: query.value.body })
        .pipe(
          Effect.catchTag('WorkerFailure', ({ message, status }) =>
            Effect.as(
              Effect.logError(`SPARQL query failed in its worker: ${message}`),
              HttpServerResponse.text(
                status === 503 ? message : 'The query could not be evaluated',
                { status },
              ),
            ),
          ),
        );
    });
  };

/**
 * Federation for the in-memory SPARQL engine: an `Engine.ServiceHandler`
 * that evaluates `SERVICE <endpoint> { … }` patterns remotely with the
 * SPARQL client, and an `Engine.Loader` that fetches documents for `LOAD`.
 *
 * ```ts
 * const EngineLive = Federation.layerEngine().pipe(
 *   Layer.provide(Store.layerMemory(data)),
 *   Layer.provide(FetchHttpClient.layer),
 * );
 * ```
 *
 * @since 0.1.0
 */
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Stream from 'effect/Stream';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import * as Serialization from '../Serialization.ts';
import type * as Term from '../Term.ts';
import * as Engine from './Engine.ts';
import { EvaluationError, UpdateError } from './Errors.ts';
import * as Generator from './Generator.ts';
import * as Store from './Store.ts';
import type * as ClientErrors from './ClientErrors.ts';
import * as ClientFormats from './ClientFormats.ts';
import * as SparqlClient from './SparqlClient.ts';

/**
 * Client settings used for remote endpoints (everything but the endpoint
 * URLs).
 *
 * @since 0.1.0
 * @category models
 */
export type RemoteConfig = Omit<
  SparqlClient.Config,
  'endpoint' | 'updateEndpoint' | 'graphStoreEndpoint'
>;

/**
 * The query sent to a remote endpoint for a `SERVICE` pattern:
 * `SELECT * WHERE { … }` with the prefixes of the original query. Throws a
 * `Generator.GenerateError` for a pattern SPARQL cannot write.
 *
 * @since 0.1.0
 * @category federation
 */
export const serviceQuery = (service: Parameters<Engine.ServiceHandler>[1]): string => {
  const prologue = Record.toEntries(service.prefixes)
    .map(([prefix, iri]) => `PREFIX ${prefix}: <${iri}>\n`)
    .join('');
  return `${prologue}SELECT * WHERE ${Generator.printPattern(service.pattern, service.prefixes)}`;
};

const describeError = (sparqlClientError: ClientErrors.SparqlClientError): string =>
  Predicate.isTagged(sparqlClientError, 'HttpStatusError')
    ? sparqlClientError.message
    : `${sparqlClientError._tag}: ${sparqlClientError.message}`;

/**
 * Builds a `SERVICE` handler that sends each remote pattern to its endpoint
 * with the `HttpClient` from the context. Clients are cached per endpoint.
 *
 * @since 0.1.0
 * @category federation
 */
export const serviceHandler = (
  config: RemoteConfig = {},
): Effect.Effect<Engine.ServiceHandler, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<HttpClient.HttpClient>();

    const clients = MutableHashMap.empty<string, SparqlClient.SparqlClientShape>();
    const clientFor = (endpoint: Term.NamedNode) =>
      Effect.suspend(() => {
        const cached = MutableHashMap.get(clients, endpoint.value);
        if (Option.isSome(cached)) return Effect.succeed(cached.value);
        return Effect.tap(
          Effect.provideContext(
            SparqlClient.make({ ...config, endpoint: endpoint.value }),
            context,
          ),
          (client) => Effect.sync(() => MutableHashMap.set(clients, endpoint.value, client)),
        );
      });
    return (endpoint, service) =>
      Stream.unwrap(
        Effect.map(clientFor(endpoint), (client) =>
          Stream.unwrap(
            Effect.map(
              Effect.sync(() => serviceQuery(service)).pipe(
                Effect.catchDefect((data) =>
                  Generator.isGenerateError(data) ? Effect.fail(data) : Effect.die(data),
                ),
              ),
              client.selectBindings,
            ),
          ).pipe(
            Stream.mapError(
              (sparqlClientError) =>
                new EvaluationError({
                  message: `SERVICE <${endpoint.value}> failed: ${describeError(sparqlClientError)}`,
                  cause: sparqlClientError,
                }),
            ),
          ),
        ),
      ).pipe(Stream.withSpan('Federation.service', { attributes: { endpoint: endpoint.value } }));
  });

const loadFailed = (iri: Term.NamedNode, message: string, cause?: unknown) =>
  new UpdateError({ message: `LOAD <${iri.value}> failed: ${message}`, cause });

/**
 * Builds a `LOAD` handler that fetches documents over HTTP and parses them
 * with the `Serialization.Formats` service (or the default formats), by
 * media type or, failing that, by file extension.
 *
 * @since 0.1.0
 * @category federation
 */
export const loader = (
  config: Pick<RemoteConfig, 'headers' | 'timeout'> = {},
): Effect.Effect<Engine.Loader, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const formats = Option.getOrElse(
      yield* Effect.serviceOption(Serialization.Formats),
      () => ClientFormats.defaults,
    );

    const accept = ClientFormats.acceptHeader(formats);
    return (iri: Term.NamedNode) =>
      Effect.gen(function* () {
        const request = HttpClientRequest.get(iri.value, {
          headers: { ...config.headers, accept },
        });
        const exchange = Effect.flatMap(http.execute(request), (response) =>
          Effect.map(response.text, (text) => ({ response, text })),
        );
        const { response, text } = yield* (
          config.timeout === undefined
            ? exchange
            : Effect.timeoutOrElse(exchange, {
                duration: config.timeout,
                orElse: () => Effect.fail(loadFailed(iri, 'timed out')),
              })
        ).pipe(
          Effect.mapError((error) =>
            Predicate.isTagged(error, 'UpdateError')
              ? error
              : loadFailed(iri, error.message, error),
          ),
        );
        if (response.status < 200 || response.status >= 300) {
          return yield* loadFailed(iri, `status ${response.status}`);
        }
        const mediaType = ((response.headers['content-type'] ?? '').split(';', 1)[0] ?? '').trim();
        const byType = Serialization.parserFor(formats, mediaType);
        const extension = new URL(iri.value).pathname.replace(/^.*\./, '');
        const parser = Option.isSome(byType)
          ? byType
          : Serialization.parserForExtension(formats, extension);
        if (Option.isNone(parser)) {
          return yield* loadFailed(iri, `unsupported media type '${mediaType}'`);
        }
        const parsed = yield* parser.value
          .parse(text, { baseIri: iri.value })
          .pipe(
            Effect.mapError((error) => loadFailed(iri, Serialization.formatError(error), error)),
          );

        return parsed.dataset;
      }).pipe(Effect.withSpan('Federation.load', { attributes: { iri: iri.value } }));
  });

/**
 * A `SparqlEngine` layer whose `SERVICE` patterns are evaluated remotely and
 * whose `LOAD` fetches documents over HTTP.
 *
 * @since 0.1.0
 * @category layers
 */
export const layerEngine = (
  options: Engine.EngineOptions = {},
  config: RemoteConfig = {},
): Layer.Layer<Engine.SparqlEngine, never, Store.QuadStore | HttpClient.HttpClient> =>
  Layer.effect(
    Engine.SparqlEngine,
    Effect.gen(function* () {
      const store = yield* Store.QuadStore;
      const service = yield* serviceHandler(config);
      const load = yield* loader(config);

      return Engine.make(store, {
        ...options,
        service: options.service ?? service,
        load: options.load ?? load,
      });
    }),
  );

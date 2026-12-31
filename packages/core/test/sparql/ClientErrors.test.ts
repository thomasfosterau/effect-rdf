/**
 * Error handling against a mocked `HttpClient`.
 */
import { describe, expect, it } from '@effect/vitest';
import * as Headers from 'effect/http/Headers';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Redacted from 'effect/Redacted';
import * as Layer from 'effect/Layer';
import * as Schedule from 'effect/Schedule';
import * as Stream from 'effect/Stream';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientError from 'effect/http/HttpClientError';
import type * as HttpClientRequest from 'effect/http/HttpClientRequest';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as Term from '../../src/Term.ts';
import * as Ast from '../../src/sparql/Ast.ts';
import * as ClientErrors from '../../src/sparql/ClientErrors.ts';
import * as SparqlClient from '../../src/sparql/SparqlClient.ts';
import { withLayer } from './support/layer.ts';

const ENDPOINT = 'http://mock.test/sparql';

type Handler = (
  request: HttpClientRequest.HttpClientRequest,
) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>;

const respond =
  (
    body: string | Stream.Stream<string, HttpClientError.HttpClientError>,
    init: { status?: number; contentType?: string } = {},
  ): Handler =>
  (request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(
          Predicate.isString(body) ? body : Stream.toReadableStream(Stream.encodeText(body)),
          {
            status: init.status ?? 200,
            headers: init.contentType === undefined ? {} : { 'content-type': init.contentType },
          },
        ),
      ),
    );

const withMock = <A, E>(
  handler: Handler,
  effect: Effect.Effect<A, E, SparqlClient.SparqlClient>,
  config: Partial<SparqlClient.Config> = {},
) =>
  withLayer(
    SparqlClient.layer({
      endpoint: ENDPOINT,
      graphStoreEndpoint: `${ENDPOINT}/gsp`,
      ...config,
    }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, HttpClient.make(handler)))),
  )(effect);

const selectAll = Effect.flatMap(Effect.service(SparqlClient.SparqlClient), (sparqlClientShape) =>
  Stream.runCollect(sparqlClientShape.select('SELECT * {}')),
);

const JSON_RESULTS = 'application/sparql-results+json';

describe('SparqlClient errors', () => {
  it.effect('sends Redacted header values revealed', () => {
    const seen: Array<string> = [];
    return withMock(
      (request) => {
        seen.push(request.headers['authorization'] ?? '');
        return respond('{"head":{"vars":[]},"results":{"bindings":[]}}', {
          contentType: JSON_RESULTS,
        })(request);
      },
      Effect.map(selectAll, () => expect(seen).toEqual(['Bearer secret'])),
      { headers: { authorization: Redacted.make('Bearer secret') } },
    );
  });

  it.effect('fails with GenerateError for an AST it cannot write, sending nothing', () => {
    const sent: Array<string> = [];
    const query = Ast.select({
      where: Ast.group([]),
      projection: [Term.variable('x } . ?y ?z ?w')],
    });
    return withMock(
      (request) => {
        sent.push(request.url);
        return respond('{}', { contentType: JSON_RESULTS })(request);
      },
      Effect.gen(function* () {
        const client = yield* SparqlClient.SparqlClient;
        const error = yield* Effect.flip(Stream.runCollect(client.select(query)));
        expect(error._tag).toBe('GenerateError');
        expect(ClientErrors.isSparqlClientError(error)).toBe(true);
        expect(ClientErrors.isTransient(error)).toBe(false);
        expect((yield* Effect.flip(client.query(query)))._tag).toBe('GenerateError');
        expect(sent).toEqual([]);
      }),
    );
  });

  it.effect('maps transport failures', () =>
    withMock(
      (request) =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              description: 'connection refused',
            }),
          }),
        ),
      Effect.gen(function* () {
        const error = yield* Effect.flip(selectAll);
        expect(error._tag).toBe('TransportError');
        expect(error.message).toContain('connection refused');
        expect(ClientErrors.isSparqlClientError(error)).toBe(true);
        expect(ClientErrors.isTransient(error)).toBe(true);
      }),
    ),
  );

  it.effect('keeps the status and body of HTTP errors', () =>
    withMock(
      respond('Query timed out on the server', { status: 500, contentType: 'text/plain' }),
      Effect.gen(function* () {
        const error = yield* Effect.flip(selectAll);
        expect(error).toMatchObject({
          _tag: 'HttpStatusError',
          status: 500,
          method: 'GET',
          body: 'Query timed out on the server',
        });
        expect(ClientErrors.isTransient(error)).toBe(false);
      }),
    ),
  );

  it.effect('reports malformed responses', () =>
    Effect.gen(function* () {
      const json = yield* withMock(
        respond('{"head":{"vars":["x"]},"results":{"bindings":[{"x":', {
          contentType: JSON_RESULTS,
        }),
        Effect.flip(selectAll),
      );
      expect(json).toMatchObject({ _tag: 'MalformedResponseError', contentType: JSON_RESULTS });
      const turtle = yield* withMock(
        respond('<a> <b> .', { contentType: 'text/turtle' }),
        Effect.flatMap(Effect.service(SparqlClient.SparqlClient), (sparqlClientShape) =>
          Effect.flip(sparqlClientShape.constructDataset('CONSTRUCT WHERE { ?s ?p ?o }')),
        ),
      );
      expect(turtle._tag).toBe('MalformedResponseError');
      const noLocation = yield* withMock(
        respond('', { status: 201 }),
        Effect.flatMap(Effect.service(SparqlClient.SparqlClient), (sparqlClientShape) =>
          Effect.flip(sparqlClientShape.createGraph([])),
        ),
      );
      expect(noLocation._tag).toBe('MalformedResponseError');
    }),
  );

  it.effect('validates the rest of an ASK response after receiving the boolean', () =>
    Effect.gen(function* () {
      const error = yield* withMock(
        respond(Stream.make('{"head":{},"boolean":true}', '!'), { contentType: JSON_RESULTS }),
        Effect.flip(SparqlClient.ask('ASK {}')),
      );
      expect(error).toMatchObject({ _tag: 'MalformedResponseError', contentType: JSON_RESULTS });

      const value = yield* withMock(
        respond(Stream.make('{"boolean":false,', '"head":{}}'), { contentType: JSON_RESULTS }),
        SparqlClient.ask('ASK {}'),
      );
      expect(value).toBe(false);
    }),
  );

  it.effect('propagates a body read failure after an ASK boolean without retrying', () => {
    let attempts = 0;
    return withMock(
      (request) => {
        attempts++;
        const failure = new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description: 'connection lost' }),
        });
        const body = Stream.concat(
          Stream.succeed('{"head":{},"boolean":true}'),
          Stream.fail(failure),
        );
        return respond(body, { contentType: JSON_RESULTS })(request);
      },
      Effect.gen(function* () {
        const error = yield* Effect.flip(SparqlClient.ask('ASK {}'));
        expect(error).toMatchObject({
          _tag: 'MalformedResponseError',
          contentType: JSON_RESULTS,
          cause: { _tag: 'HttpClientError', reason: { _tag: 'DecodeError' } },
        });
        expect(attempts).toBe(1);
      }),
      { retry: Schedule.recurs(1), retryWhile: () => true },
    );
  });

  it.effect('rejects a missing results body and the wrong query form', () =>
    Effect.gen(function* () {
      const malformed = { _tag: 'MalformedResponseError', contentType: JSON_RESULTS };
      const missing = yield* withMock(
        respond('{"head":{}}', { contentType: JSON_RESULTS }),
        Effect.flip(Stream.runDrain(SparqlClient.select('SELECT * {}'))),
      );
      expect(missing).toMatchObject(malformed);
      const notBoolean = yield* withMock(
        respond('{"head":{"vars":[]},"results":{"bindings":[]}}', { contentType: JSON_RESULTS }),
        Effect.flip(SparqlClient.ask('ASK {}')),
      );
      expect(notBoolean).toMatchObject(malformed);
      yield* withMock(
        respond('{"head":{},"boolean":false}', { contentType: JSON_RESULTS }),
        Effect.gen(function* () {
          const client = yield* SparqlClient.SparqlClient;
          const streamed = yield* Effect.flip(Stream.runDrain(client.select('SELECT * {}')));
          expect(streamed).toMatchObject(malformed);
          expect(yield* Effect.flip(client.selectAll('SELECT * {}'))).toMatchObject(malformed);
        }),
      );
    }),
  );

  it.effect('keeps projected variables in order for an empty SELECT with the head last', () =>
    withMock(
      respond(Stream.make('{"results":{"bindings":[]},', '"head":{"vars":["z","a"]}}'), {
        contentType: JSON_RESULTS,
      }),
      Effect.gen(function* () {
        const client = yield* SparqlClient.SparqlClient;
        expect(yield* client.selectAll('SELECT ?z ?a {}')).toEqual({
          _tag: 'ResultSet',
          variables: ['z', 'a'],
          bindings: [],
        });
      }),
    ),
  );

  it.effect('streams SELECT rows before validating later chunks', () =>
    withMock(
      respond(Stream.make('{"head":{"vars":[]},"results":{"bindings":[{}', ']}}!'), {
        contentType: JSON_RESULTS,
      }),
      Effect.gen(function* () {
        const first = yield* Stream.runHead(SparqlClient.select('SELECT * {}'));
        expect(yield* Effect.fromOption(first)).toEqual({});
      }),
    ),
  );

  it.effect('rejects unsupported media types', () =>
    Effect.gen(function* () {
      const select = yield* withMock(
        respond('<html></html>', { contentType: 'text/html' }),
        Effect.flip(selectAll),
      );
      expect(select).toMatchObject({ _tag: 'UnsupportedMediaTypeError', contentType: 'text/html' });
      const graph = yield* withMock(
        respond('<html></html>', { contentType: 'text/html' }),
        Effect.flatMap(Effect.service(SparqlClient.SparqlClient), (sparqlClientShape) =>
          Effect.flip(sparqlClientShape.constructDataset('CONSTRUCT WHERE { ?s ?p ?o }')),
        ),
      );
      expect(graph._tag).toBe('UnsupportedMediaTypeError');
    }),
  );

  it.live('times out', () =>
    withMock(
      () => Effect.never,
      Effect.gen(function* () {
        const error = yield* Effect.flip(selectAll);
        expect(error._tag).toBe('TimeoutError');
        expect(error.message).toContain('timed out');
      }),
      { timeout: '20 millis' },
    ),
  );

  it.effect('retries transient failures with the configured schedule', () =>
    Effect.gen(function* () {
      let attempts = 0;
      const flaky: Handler = (request) => {
        attempts++;
        return attempts < 3
          ? respond('busy', { status: 503 })(request)
          : respond('{"head":{},"boolean":true}', { contentType: JSON_RESULTS })(request);
      };
      const value = yield* withMock(
        flaky,
        Effect.flatMap(Effect.service(SparqlClient.SparqlClient), (sparqlClientShape) =>
          sparqlClientShape.ask('ASK {}'),
        ),
        { retry: Schedule.recurs(5) },
      );
      expect(value).toBe(true);
      expect(attempts).toBe(3);

      // Non-transient errors are not retried.
      let badAttempts = 0;
      const bad: Handler = (request) => {
        badAttempts++;
        return respond('syntax error', { status: 400 })(request);
      };
      const error = yield* withMock(
        bad,
        Effect.flatMap(Effect.service(SparqlClient.SparqlClient), (sparqlClientShape) =>
          Effect.flip(sparqlClientShape.ask('ASK {')),
        ),
        { retry: Schedule.recurs(5) },
      );
      expect(error._tag).toBe('HttpStatusError');
      expect(badAttempts).toBe(1);

      // Giving up after the schedule is exhausted.
      let always = 0;
      const down: Handler = (request) => {
        always++;
        return respond('down', { status: 503 })(request);
      };
      const last = yield* withMock(
        down,
        Effect.flatMap(Effect.service(SparqlClient.SparqlClient), (sparqlClientShape) =>
          Effect.flip(sparqlClientShape.ask('ASK {}')),
        ),
        { retry: Schedule.recurs(2) },
      );
      expect(Predicate.isTagged(last, 'HttpStatusError') && last.status).toBe(503);
      expect(always).toBe(3);
    }),
  );

  it.effect('sends configured and per-request headers', () =>
    Effect.gen(function* () {
      let seen = Headers.empty;
      let url = '';
      const capture: Handler = (request) => {
        seen = request.headers;
        url = request.url;
        return respond('{"head":{},"boolean":true}', { contentType: JSON_RESULTS })(request);
      };
      yield* withMock(
        capture,
        Effect.flatMap(Effect.service(SparqlClient.SparqlClient), (sparqlClientShape) =>
          sparqlClientShape.ask('ASK {}', { headers: { 'x-request': '1' } }),
        ),
        { headers: { authorization: 'Bearer token' } },
      );
      expect(seen['authorization']).toBe('Bearer token');
      expect(seen['x-request']).toBe('1');
      expect(seen['accept']).toContain('application/sparql-results+json');
      expect(url).toBe(ENDPOINT);
    }),
  );
});

import { assert, describe, expect, it } from '@effect/vitest';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import type * as HttpClientResponse from 'effect/http/HttpClientResponse';
import { Dataset, Isomorphism, Serialization, Term } from '@thomasfosterau/effect-rdf';
import { Engine, Results, Store } from '../../src/sparql/index.ts';
import * as ServerFormats from '../../src/sparql/ServerFormats.ts';
import type * as Options from '../../src/sparql/Options.ts';
import * as Protocol from '../../src/sparql/Protocol.ts';
import * as SparqlServer from '../../src/sparql/SparqlServer.ts';
import * as Testing from '../../src/sparql/Testing.ts';
import { withLayer } from './support/layer.ts';

/** The value of an `Option` the test expects to be present. */
const some = <A>(option: Option.Option<A>, label: string): A =>
  Option.getOrElse(option, () => assert.fail(`${label}: expected a value`));

const ex = (text: string) => Term.namedNode(`http://example.org/${text}`);
const data = Dataset.make(
  Term.quad(ex('alice'), ex('name'), Term.literal('Alice')),
  Term.quad(ex('bob'), ex('name'), Term.literal('Bob')),
  Term.quad(ex('carol'), ex('name'), Term.literal('Carol', 'en')),
  Term.quad(ex('alice'), ex('knows'), ex('bob'), ex('g1')),
);

const BASE = 'http://localhost';

const formats = Effect.runSync(
  Effect.scoped(
    Effect.map(Layer.build(ServerFormats.layer), (context) =>
      Context.get(context, Serialization.Formats),
    ),
  ),
);

const withServer = <A, E>(
  transform: (client: HttpClient.HttpClient) => Effect.Effect<A, E>,
  options?: Options.Options,
  services: Layer.Layer<SparqlServer.Requirements> = SparqlServer.layerMemoryServices(data),
) =>
  Effect.gen(function* () {
    const client = yield* Testing.makeClient(options);
    return yield* transform(client);
  }).pipe(withLayer(services));

const get = (client: HttpClient.HttpClient, path: string, headers: Record<string, string> = {}) =>
  client.execute(HttpClientRequest.get(`${BASE}${path}`, { headers }));

const post = (
  client: HttpClient.HttpClient,
  path: string,
  body: string,
  contentType?: string,
  headers: Record<string, string> = {},
) => {
  let request = HttpClientRequest.post(`${BASE}${path}`, { headers }).pipe(
    HttpClientRequest.bodyText(body),
    HttpClientRequest.removeHeader('content-type'),
  );
  if (contentType !== undefined) {
    request = HttpClientRequest.setHeader(request, 'content-type', contentType);
  }
  return client.execute(request);
};

const callback = (query: string) => `/sparql?query=${encodeURIComponent(query)}`;

const mediaType = (httpClientResponse: HttpClientResponse.HttpClientResponse) =>
  ((httpClientResponse.headers['content-type'] ?? '').split(';')[0] ?? '').trim();

const SELECT = 'SELECT ?s ?name WHERE { ?s <http://example.org/name> ?name } ORDER BY ?name';

describe('SPARQL endpoint', () => {
  it.effect('negotiates SELECT result formats', () =>
    withServer((client) =>
      Effect.gen(function* () {
        yield* Effect.forEach(
          Results.codecs,
          Effect.fnUntraced(function* (codec) {
            const result = yield* get(client, callback(SELECT), { accept: codec.format.mediaType });
            expect(result.status).toBe(200);
            expect(mediaType(result)).toBe(codec.format.mediaType);
            const parsed = yield* codec.parse(yield* result.text);
            assert(Predicate.isTagged(parsed, 'ResultSet'));
            expect(parsed.bindings).toHaveLength(3);
          }),
          { concurrency: 1, discard: true },
        );
        // Default: JSON.
        const httpClientResponse = yield* get(client, callback(SELECT));
        expect(mediaType(httpClientResponse)).toBe('application/sparql-results+json');
        // Wildcards and q-values.
        const xml = yield* get(client, callback(SELECT), {
          accept: 'text/html;q=0.9, application/sparql-results+xml',
        });
        expect(mediaType(xml)).toBe('application/sparql-results+xml');
        // An explicit exclusion beats a wildcard.
        const excluded = yield* get(client, callback(SELECT), {
          accept: 'application/sparql-results+json;q=0, application/json;q=0, */*',
        });
        expect(excluded.status).toBe(200);
        expect(mediaType(excluded)).not.toMatch(/json/);
        const none = yield* get(client, callback(SELECT), { accept: '*/*;q=0' });
        expect(none.status).toBe(406);
      }),
    ),
  );

  it.effect('answers ASK in JSON and XML', () =>
    withServer((client) =>
      Effect.forEach(
        ['application/sparql-results+json', 'application/sparql-results+xml'],
        Effect.fnUntraced(function* (accept) {
          const httpClientResponse = yield* get(client, callback('ASK { ?s ?p "Bob" }'), {
            accept,
          });
          const parsed = yield* some(Results.codecFor(accept), accept).parse(
            yield* httpClientResponse.text,
          );
          expect(parsed).toEqual({ _tag: 'Boolean', value: true });
        }),
        { concurrency: 1, discard: true },
      ),
    ),
  );

  it.effect('negotiates CONSTRUCT / DESCRIBE graph formats', () =>
    withServer((client) =>
      Effect.gen(function* () {
        const construct = 'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }';
        const expected = Dataset.filter(data, (quad) => Term.isDefaultGraph(quad.graph));
        yield* Effect.forEach(
          formats.serializers,
          Effect.fnUntraced(function* (serializer) {
            const result = yield* get(client, callback(construct), {
              accept: serializer.format.mediaType,
            });
            expect(result.status).toBe(200);
            expect(mediaType(result)).toBe(serializer.format.mediaType);
            const parser = some(
              Serialization.parserFor(formats, mediaType(result)),
              mediaType(result),
            );
            const parsed = yield* parser.parse(yield* result.text, { baseIri: BASE });
            expect(Isomorphism.isomorphic(parsed.dataset, expected)).toBe(true);
          }),
          { concurrency: 1, discard: true },
        );
        const httpClientResponse = yield* get(
          client,
          callback('DESCRIBE <http://example.org/alice>'),
        );
        expect(mediaType(httpClientResponse)).toBe('text/turtle');
        expect(yield* httpClientResponse.text).toContain('Alice');
      }),
    ),
  );

  it.effect('answers 406 when no format is acceptable', () =>
    withServer((client) =>
      Effect.gen(function* () {
        const firstHttpClientResponse = yield* get(client, callback(SELECT), {
          accept: 'image/png',
        });
        expect(firstHttpClientResponse.status).toBe(406);
        const secondHttpClientResponse = yield* get(
          client,
          callback('CONSTRUCT WHERE { ?s ?p ?o }'),
          {
            accept: 'application/sparql-results+json',
          },
        );
        expect(secondHttpClientResponse.status).toBe(406);
      }),
    ),
  );

  it.effect('accepts POST queries (form and direct) with dataset parameters', () =>
    withServer((client) =>
      Effect.gen(function* () {
        const form = yield* post(
          client,
          '/sparql',
          `query=${encodeURIComponent('SELECT * { ?s ?p ?o }')}&default-graph-uri=${encodeURIComponent('http://example.org/g1')}`,
          'application/x-www-form-urlencoded',
        );
        expect(form.status).toBe(200);
        const set = yield* Results.Json.parse(yield* form.text);
        expect(Predicate.isTagged(set, 'ResultSet') && set.bindings.length).toBe(1);
        const direct = yield* post(
          client,
          `/sparql?named-graph-uri=${encodeURIComponent('http://example.org/g1')}`,
          'SELECT ?g { GRAPH ?g { ?s ?p ?o } }',
          'application/sparql-query; charset=UTF-8',
        );
        const named = yield* Results.Json.parse(yield* direct.text);
        expect(Predicate.isTagged(named, 'ResultSet') && named.bindings.length).toBe(1);
      }),
    ),
  );

  it.effect('protocol dataset overrides FROM', () =>
    withServer((client) =>
      Effect.gen(function* () {
        const httpClientResponse = yield* get(
          client,
          `${callback('SELECT * FROM <http://example.org/g1> { ?s ?p ?o }')}&default-graph-uri=${encodeURIComponent('http://example.org/nothing')}`,
        );
        const set = yield* Results.Json.parse(yield* httpClientResponse.text);
        expect(Predicate.isTagged(set, 'ResultSet') && set.bindings.length).toBe(0);
      }),
    ),
  );

  it.effect('rejects malformed requests', () =>
    withServer((client) =>
      Effect.gen(function* () {
        expect((yield* get(client, callback('SELECT * {'))).status).toBe(400);
        const syntax = yield* get(client, callback('SELECT * {'));
        expect(yield* syntax.text).toMatch(/line 1/);
        expect((yield* get(client, `${callback('ASK {}')}&query=x`)).status).toBe(400);
        expect(
          (yield* get(client, `/sparql?update=${encodeURIComponent('CLEAR ALL')}`)).status,
        ).toBe(400);
        expect((yield* post(client, '/sparql', 'ASK {}', undefined)).status).toBe(415);
        expect((yield* post(client, '/sparql', 'ASK {}', 'text/plain')).status).toBe(415);
        expect(
          (yield* post(client, '/sparql', 'ASK {}', 'application/sparql-query; charset=UTF-16'))
            .status,
        ).toBe(415);
        expect(
          (yield* post(
            client,
            '/sparql',
            `query=${encodeURIComponent('ASK {}')}&update=${encodeURIComponent('CLEAR ALL')}`,
            'application/x-www-form-urlencoded',
          )).status,
        ).toBe(400);
        const put = yield* client.execute(HttpClientRequest.put(`${BASE}/sparql`));
        expect(put.status).toBe(405);
        expect(put.headers['allow']).toBe('GET, POST');
        expect((yield* get(client, '/nowhere')).status).toBe(404);
      }),
    ),
  );

  it.effect('runs updates and reports conflicts and errors', () =>
    withServer((client) =>
      Effect.gen(function* () {
        const httpClientResponse = yield* post(
          client,
          '/sparql',
          'INSERT DATA { <http://example.org/dave> <http://example.org/name> "Dave" }',
          'application/sparql-update',
        );
        expect(httpClientResponse.status).toBe(204);
        const check = yield* get(client, callback('ASK { ?s ?p "Dave" }'));
        expect(yield* check.text).toContain('true');
        const form = yield* post(
          client,
          '/sparql',
          `update=${encodeURIComponent('CREATE GRAPH <http://example.org/g1>')}`,
          'application/x-www-form-urlencoded',
        );
        expect(form.status).toBe(400);
        const conflict = yield* post(
          client,
          `/sparql?using-graph-uri=${encodeURIComponent('http://example.org/g1')}`,
          'WITH <http://example.org/g1> DELETE { ?s ?p ?o } WHERE { ?s ?p ?o }',
          'application/sparql-update',
        );
        expect(conflict.status).toBe(400);
        // using-graph-uri scopes the WHERE clause.
        const using = yield* post(
          client,
          `/sparql?using-graph-uri=${encodeURIComponent('http://example.org/g1')}`,
          'INSERT { ?s <http://example.org/seen> true } WHERE { ?s ?p ?o }',
          'application/sparql-update',
        );
        expect(using.status).toBe(204);
        const seen = yield* get(
          client,
          callback('SELECT ?s { ?s <http://example.org/seen> true }'),
        );
        const set = yield* Results.Json.parse(yield* seen.text);
        expect(Predicate.isTagged(set, 'ResultSet') && set.bindings.length).toBe(1);
      }),
    ),
  );

  it.effect('supports a separate update endpoint', () =>
    withServer(
      (client) =>
        Effect.gen(function* () {
          expect(
            (yield* post(client, '/sparql', 'CLEAR ALL', 'application/sparql-update')).status,
          ).toBe(415);
          expect(
            (yield* post(client, '/update', 'CLEAR ALL', 'application/sparql-update')).status,
          ).toBe(204);
          expect((yield* get(client, `/update?query=${encodeURIComponent('ASK {}')}`)).status).toBe(
            400,
          );
        }),
      { updatePath: '/update' },
    ),
  );

  it.effect('read-only mode', () =>
    withServer(
      (client) =>
        Effect.gen(function* () {
          expect(
            (yield* post(client, '/sparql', 'CLEAR ALL', 'application/sparql-update')).status,
          ).toBe(403);
          const put = yield* client.execute(
            HttpClientRequest.put(`${BASE}/rdf-graph-store?default`).pipe(
              HttpClientRequest.bodyText('<a:a> <a:b> <a:c> .', 'text/turtle'),
            ),
          );
          expect(put.status).toBe(405);
          expect((yield* get(client, '/rdf-graph-store?default')).status).toBe(200);
          const sd = yield* get(client, '/sparql');
          expect(yield* sd.text).not.toContain('SPARQL11Update');
        }),
      { readOnly: true },
    ),
  );

  it.effect('refuses cross-origin writes (CSRF) unless CORS admits the origin', () =>
    withServer(
      (client) =>
        Effect.gen(function* () {
          const form = 'application/x-www-form-urlencoded';
          const update = `update=${encodeURIComponent('CLEAR ALL')}`;
          const status = (headers: Record<string, string>) =>
            Effect.map(
              post(client, '/sparql', update, form, headers),
              (httpClientResponse) => httpClientResponse.status,
            );
          expect(yield* status({ origin: 'http://evil.example' })).toBe(403);
          expect(yield* status({ 'sec-fetch-site': 'cross-site' })).toBe(403);
          expect(yield* status({ origin: 'null' })).toBe(403);
          const put = yield* client.execute(
            HttpClientRequest.put(`${BASE}/rdf-graph-store?default`, {
              headers: { origin: 'http://evil.example' },
            }).pipe(HttpClientRequest.bodyText('<a:a> <a:b> <a:c> .', 'text/turtle')),
          );
          expect(put.status).toBe(403);
          // Queries stay open to any origin, and so do same-origin and CORS-admitted writes.
          expect(
            (yield* get(client, callback('ASK {}'), { origin: 'http://evil.example' })).status,
          ).toBe(200);
          expect(yield* status({ origin: 'http://app.example' })).toBe(204);
          expect(yield* status({ origin: 'http://localhost' })).toBe(204);
          expect(yield* status({})).toBe(204);
        }),
      { cors: { allowedOrigins: ['http://app.example'] } },
    ),
  );

  it.effect('limits results with maxResults', () =>
    withServer(
      (client) =>
        Effect.gen(function* () {
          const firstHttpClientResponse = yield* get(client, callback(SELECT));
          const set = yield* Results.Json.parse(yield* firstHttpClientResponse.text);
          expect(Predicate.isTagged(set, 'ResultSet') && set.bindings.length).toBe(2);
          const secondHttpClientResponse = yield* get(
            client,
            callback('CONSTRUCT WHERE { ?s ?p ?o }'),
            {
              accept: 'application/n-triples',
            },
          );
          expect((yield* secondHttpClientResponse.text).trim().split('\n')).toHaveLength(2);
        }),
      { maxResults: 2 },
    ),
  );

  it.effect('gzips results for clients that accept it when compress is on', () =>
    withServer(
      (client) =>
        Effect.gen(function* () {
          const accept = { accept: 'application/sparql-results+json' };
          const plain = yield* get(client, callback(SELECT), accept);
          expect(plain.headers['content-encoding']).toBeUndefined();
          expect(plain.headers['vary']).toContain('Accept-Encoding');
          const text = yield* plain.text;
          const zipped = yield* get(client, callback(SELECT), {
            ...accept,
            'accept-encoding': 'br;q=1, gzip;q=0.5',
          });
          expect(zipped.headers['content-encoding']).toBe('gzip');
          const bytes = yield* zipped.arrayBuffer;
          const unzipped = yield* Effect.tryPromise({
            try: () =>
              new Response(
                new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),
              ).text(),
            catch: (cause) => String(cause),
          });
          expect(unzipped).toBe(text);
          const refused = yield* get(client, callback(SELECT), {
            ...accept,
            'accept-encoding': 'gzip;q=0, *',
          });
          expect(refused.headers['content-encoding']).toBeUndefined();
        }),
      { compress: true },
    ),
  );

  it.effect('does not compress unless asked', () =>
    withServer((client) =>
      Effect.gen(function* () {
        const httpClientResponse = yield* get(client, callback(SELECT), {
          'accept-encoding': 'gzip',
        });
        expect(httpClientResponse.headers['content-encoding']).toBeUndefined();
      }),
    ),
  );

  it.live('answers 503 when a query exceeds the timeout', () => {
    // A store whose matches take a long time.
    const slow = Layer.effect(
      Store.QuadStore,
      Effect.map(Store.makeMemory(data), ({ estimate: _e, snapshotMatcher: _s, ...store }) => ({
        ...store,
        match: (pattern: Store.QuadPattern) =>
          Stream.concat(
            Stream.fromEffect(Effect.sleep('2 seconds')).pipe(Stream.drain),
            store.match(pattern),
          ),
      })),
    );
    const services = Layer.mergeAll(
      Engine.layer().pipe(Layer.provideMerge(slow)),
      ServerFormats.layer,
    );
    return withServer(
      (client) =>
        Effect.gen(function* () {
          const firstHttpClientResponse = yield* get(client, callback(SELECT));
          expect(firstHttpClientResponse.status).toBe(503);
          const secondHttpClientResponse = yield* get(
            client,
            callback('CONSTRUCT WHERE { ?s ?p ?o }'),
          );
          expect(secondHttpClientResponse.status).toBe(503);
        }),
      { queryTimeout: '50 millis' },
      services,
    );
  });

  it.effect('reports evaluation errors before the first result as 500', () =>
    withServer((client) =>
      Effect.gen(function* () {
        const httpClientResponse = yield* get(
          client,
          callback('SELECT * { SERVICE <http://remote.example/sparql> { ?s ?p ?o } }'),
        );
        expect(httpClientResponse.status).toBe(500);
        expect(yield* httpClientResponse.text).toContain('SERVICE');
      }),
    ),
  );

  it.effect('serves a service description', () =>
    withServer((client) =>
      Effect.gen(function* () {
        const httpClientResponse = yield* get(client, '/sparql', {
          accept: 'application/n-triples',
        });
        expect(httpClientResponse.status).toBe(200);
        const text = yield* httpClientResponse.text;
        expect(text).toContain(
          '<http://www.w3.org/ns/sparql-service-description#endpoint> <http://localhost/sparql>',
        );
        expect(text).toContain('<http://example.org/g1>');
        const head = yield* client.execute(HttpClientRequest.head(`${BASE}/sparql`));
        expect(head.status).toBe(200);
      }),
    ),
  );

  it.effect('adds CORS headers and answers preflight requests', () =>
    withServer(
      (client) =>
        Effect.gen(function* () {
          const httpClientResponse = yield* get(client, callback('ASK {}'), {
            origin: 'http://app.example',
          });
          expect(httpClientResponse.headers['access-control-allow-origin']).toBe(
            'http://app.example',
          );
          const pre = yield* client.execute(
            HttpClientRequest.options(`${BASE}/sparql`, {
              headers: {
                origin: 'http://app.example',
                'access-control-request-headers': 'content-type',
              },
            }),
          );
          expect(pre.status).toBe(204);
          expect(pre.headers['access-control-allow-methods']).toContain('POST');
          expect(pre.headers['access-control-allow-headers']).toBe('content-type');
          const other = yield* get(client, callback('ASK {}'), { origin: 'http://evil.example' });
          expect(other.headers['access-control-allow-origin']).toBeUndefined();
        }),
      { cors: { allowedOrigins: ['http://app.example'] } },
    ),
  );

  it.effect('uses the endpoint URL as the base IRI', () =>
    withServer((client) =>
      Effect.gen(function* () {
        const httpClientResponse = yield* get(client, callback('SELECT (<rel> AS ?x) {}'));
        const set = yield* Results.Json.parse(yield* httpClientResponse.text);
        assert(Predicate.isTagged(set, 'ResultSet'), 'Expected a result set');
        const groundTerm = set.bindings[0]?.map.get('x');
        expect(Term.isNamedNode(groundTerm) && groundTerm.value).toBe('http://localhost/rel');
      }),
    ),
  );
});

describe('Graph Store Protocol', () => {
  const gsp = '/rdf-graph-store';
  const put = (client: HttpClient.HttpClient, target: string, body: string, ct = 'text/turtle') =>
    client.execute(
      HttpClientRequest.put(`${BASE}${gsp}${target}`).pipe(HttpClientRequest.bodyText(body, ct)),
    );

  it.effect('PUT, GET, POST, DELETE and HEAD on named and default graphs', () =>
    withServer((client) =>
      Effect.gen(function* () {
        const text = `?graph=${encodeURIComponent('http://example.org/g2')}`;
        expect((yield* put(client, text, '<http://a> <http://b> <http://c> .')).status).toBe(201);
        expect((yield* put(client, text, '<http://a> <http://b> <http://d> .')).status).toBe(204);
        const firstHttpClientResponse = yield* get(client, `${gsp}${text}`, {
          accept: 'application/n-triples',
        });
        expect(yield* firstHttpClientResponse.text).toBe('<http://a> <http://b> <http://d> .\n');
        const secondHttpClientResponse = yield* client.execute(
          HttpClientRequest.post(`${BASE}${gsp}${text}`).pipe(
            HttpClientRequest.bodyText(
              '{"@id":"http://a","http://b":{"@id":"http://e"}}',
              'application/ld+json',
            ),
          ),
        );
        expect(secondHttpClientResponse.status).toBe(204);
        const after = yield* get(client, `${gsp}${text}`, { accept: 'application/n-triples' });
        expect((yield* after.text).trim().split('\n')).toHaveLength(2);
        expect((yield* client.execute(HttpClientRequest.head(`${BASE}${gsp}${text}`))).status).toBe(
          200,
        );
        expect(
          (yield* client.execute(HttpClientRequest.delete(`${BASE}${gsp}${text}`))).status,
        ).toBe(204);
        expect((yield* get(client, `${gsp}${text}`)).status).toBe(404);
        expect((yield* client.execute(HttpClientRequest.head(`${BASE}${gsp}${text}`))).status).toBe(
          404,
        );
        expect(
          (yield* client.execute(HttpClientRequest.delete(`${BASE}${gsp}${text}`))).status,
        ).toBe(404);
        // The default graph.
        const thirdHttpClientResponse = yield* get(client, `${gsp}?default`, {
          accept: 'application/n-triples',
        });
        expect((yield* thirdHttpClientResponse.text).trim().split('\n')).toHaveLength(3);
        expect(
          (yield* client.execute(HttpClientRequest.delete(`${BASE}${gsp}?default`))).status,
        ).toBe(204);
        const empty = yield* get(client, `${gsp}?default`, { accept: 'application/n-triples' });
        expect((yield* empty.text).trim()).toBe('');
      }),
    ),
  );

  it.effect('direct graph identification and graph creation by POST', () =>
    withServer((client) =>
      Effect.gen(function* () {
        expect((yield* put(client, '/people/1', '<#me> <http://b> "x" .')).status).toBe(201);
        // Relative IRIs resolve against the graph IRI.
        const check = yield* get(
          client,
          callback(
            'ASK { GRAPH <http://localhost/rdf-graph-store/people/1> { <http://localhost/rdf-graph-store/people/1#me> ?p ?o } }',
          ),
        );
        expect(yield* check.text).toContain('true');
        const created = yield* client.execute(
          HttpClientRequest.post(`${BASE}${gsp}`).pipe(
            HttpClientRequest.bodyText('<http://a> <http://b> "new" .', 'application/n-triples'),
          ),
        );
        expect(created.status).toBe(201);
        const location = created.headers['location'] ?? assert.fail('expected a Location header');
        expect(location.startsWith('http://localhost/rdf-graph-store/')).toBe(true);
        const fetched = yield* get(client, `${gsp}?graph=${encodeURIComponent(location)}`, {
          accept: 'application/n-triples',
        });
        expect(yield* fetched.text).toContain('"new"');
        const direct = yield* client.execute(HttpClientRequest.get(location));
        expect(direct.status).toBe(200);
      }),
    ),
  );

  it.effect('rejects bad requests', () =>
    withServer((client) =>
      Effect.gen(function* () {
        expect((yield* put(client, '?default', 'not turtle', 'text/turtle')).status).toBe(400);
        expect((yield* put(client, '?default', 'x', 'application/x-unknown')).status).toBe(415);
        expect(
          (yield* put(client, '?default', 'x', 'text/turtle; charset=ISO-8859-1')).status,
        ).toBe(415);
        expect((yield* get(client, `${gsp}?default&graph=x`)).status).toBe(400);
        expect((yield* get(client, gsp)).status).toBe(400);
        expect((yield* get(client, `${gsp}?default`, { accept: 'image/png' })).status).toBe(406);
        const patch = yield* client.execute(HttpClientRequest.patch(`${BASE}${gsp}?default`));
        expect(patch.status).toBe(405);
      }),
    ),
  );
});

describe('Protocol', () => {
  it('parses content types', () => {
    expect(Protocol.parseContentType('Text/Turtle; Charset="UTF-8"')).toEqual(
      Option.some({ mediaType: 'text/turtle', parameters: { charset: 'UTF-8' } }),
    );
    expect(Protocol.parseContentType()).toEqual(Option.none());
    expect(
      Protocol.isNonUtf8(
        Option.getOrElse(Protocol.parseContentType('a/b; charset=utf8'), () =>
          assert.fail('expected a content type'),
        ),
      ),
    ).toBe(false);
    expect(
      Protocol.isNonUtf8(
        Option.getOrElse(Protocol.parseContentType('a/b; charset=latin1'), () =>
          assert.fail('expected a content type'),
        ),
      ),
    ).toBe(true);
  });
});

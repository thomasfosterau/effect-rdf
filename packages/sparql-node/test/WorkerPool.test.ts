/**
 * `NodeSparqlServer.layerMemory({ workers })`, over real worker threads and a
 * real socket, and the pool under it where a test has to reach a thread.
 */
import { describe, expect, it, layer } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Schedule from 'effect/Schedule';
import * as Stream from 'effect/Stream';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import * as HttpServer from 'effect/http/HttpServer';
import { Dataset, Term } from '@thomasfosterau/effect-rdf';
import * as Engine from '@thomasfosterau/effect-rdf/sparql/Engine';
import { EvaluationError } from '@thomasfosterau/effect-rdf/sparql/Errors';
import * as Functions from '@thomasfosterau/effect-rdf/sparql/Functions';
import * as Store from '@thomasfosterau/effect-rdf/sparql/Store';
import * as Changes from '../src/internal/changes.ts';
import * as ReplicatedStore from '../src/internal/replicatedStore.ts';
import * as WorkerPool from '../src/internal/workerPool.ts';
import * as NodeSparqlServer from '../src/NodeSparqlServer.ts';

const ex = (text: string) => Term.namedNode(`http://example.org/${text}`);
const people = Dataset.fromIterable(
  Array.makeBy(3000, (index) =>
    Term.quad(ex(`p${index}`), ex('name'), Term.literal(`Person ${index}`)),
  ),
);

/** Joins every quad with every other, twice: it would run for hours. */
const ENDLESS = 'SELECT (COUNT(*) AS ?n) { ?a ?b ?c . ?d ?e ?f . ?g ?h ?i }';

const serve = (options: Partial<NodeSparqlServer.MemoryServeOptions>) =>
  HttpServer.layerTestClient.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provideMerge(
      NodeSparqlServer.layerMemory({
        port: 0,
        host: '127.0.0.1',
        logging: false,
        data: people,
        workers: 2,
        ...options,
      }),
    ),
  );

const send = (type: string, text: string, accept = 'text/csv') =>
  Effect.flatMap(HttpClient.HttpClient, (client) =>
    client.execute(
      HttpClientRequest.post('/sparql', { headers: { accept } }).pipe(
        HttpClientRequest.bodyText(text, `application/sparql-${type}`),
      ),
    ),
  );
const query = (text: string, accept?: string) =>
  Effect.flatMap(send('query', text, accept), (response) => response.text);
const update = (text: string) =>
  Effect.map(send('update', text), (response) => expect(response.status).toBe(204));

/** Retries until an assertion holds. */
const eventually = (check: () => void) =>
  Effect.try({
    try: check,
    catch: (error) => new EvaluationError({ message: String(error) }),
  }).pipe(Effect.retry(Schedule.max([Schedule.spaced('20 millis'), Schedule.recurs(250)])));

layer(serve({ workers: 3 }), { excludeTestServices: true })('a server with workers', (test) => {
  test.effect('answers a query after an update with that update, on every worker', () =>
    Effect.gen(function* () {
      const count = Effect.map(query('SELECT (COUNT(*) AS ?n) { ?s <urn:seq> ?o }'), (csv) =>
        Number(csv.split('\r\n')[1]),
      );
      // Each writer checks its own updates while the others write and read.
      yield* Effect.forEach(
        Array.range(1, 4),
        (writer) =>
          Effect.forEach(
            Array.range(1, 15),
            (step) =>
              Effect.gen(function* () {
                yield* update(`INSERT DATA { <urn:w${writer}-${step}> <urn:seq> ${step} }`);
                // More at once than there are workers, so that each takes some.
                const seen = yield* Effect.all(
                  Array.replicate(
                    query(
                      `ASK { <urn:w${writer}-${step}> <urn:seq> ${step} }`,
                      'application/sparql-results+json',
                    ),
                    6,
                  ),
                  { concurrency: 'unbounded' },
                );
                expect(seen.every((answer) => answer.includes('true'))).toBe(true);
              }),
            { concurrency: 1 },
          ),
        { concurrency: 'unbounded' },
      );
      expect(yield* Effect.all(Array.replicate(count, 9), { concurrency: 'unbounded' })).toEqual(
        Array.replicate(60, 9),
      );
      yield* update('DELETE WHERE { ?s <urn:seq> ?o }');
      expect(yield* Effect.all(Array.replicate(count, 9), { concurrency: 'unbounded' })).toEqual(
        Array.replicate(0, 9),
      );
    }),
  );

  test.effect('never takes a blank node it makes for one of the data', () =>
    Effect.gen(function* () {
      yield* update('INSERT DATA { [] <urn:old> 1 . [] <urn:old> 2 . [] <urn:old> 3 }');
      const graph = yield* query(
        'CONSTRUCT { ?s <urn:old> ?o . [] <urn:new> ?o } WHERE { ?s <urn:old> ?o }',
        'application/n-triples',
      );
      const subjects = graph.split('\n').flatMap((line) => line.match(/^_:\S+/) ?? []);
      expect(subjects).toHaveLength(6);
      expect(Array.dedupe(subjects)).toHaveLength(6);
    }),
  );

  test.effect('reports errors, and leaves everything but queries to the main thread', () =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const broken = yield* send('query', 'SELECT * {');
      expect(broken.status).toBe(400);
      expect(yield* broken.text).toContain('Syntax error at line 1');
      const form = yield* client.execute(
        HttpClientRequest.post('/sparql').pipe(
          HttpClientRequest.bodyUrlParams({ update: 'INSERT DATA { <urn:form> <urn:p> 1 }' }),
        ),
      );
      expect(form.status).toBe(204);
      const both = yield* client.execute(
        HttpClientRequest.post('/sparql').pipe(
          HttpClientRequest.bodyUrlParams({ query: 'ASK {}', update: 'CLEAR ALL' }),
        ),
      );
      expect(both.status).toBe(400);
      const asked = yield* client.execute(
        HttpClientRequest.post('/sparql').pipe(
          HttpClientRequest.bodyUrlParams({ query: 'ASK { <urn:form> ?p ?o }' }),
        ),
      );
      expect(yield* asked.text).toContain('true');
      const description = yield* client.execute(HttpClientRequest.get('/sparql'));
      expect(yield* description.text).toContain('sd:Service');
      const put = yield* client.execute(
        HttpClientRequest.put('/rdf-graph-store?graph=urn:g').pipe(
          HttpClientRequest.bodyText('<urn:a> <urn:b> "c" .', 'text/turtle'),
        ),
      );
      expect(put.status).toBe(201);
      expect(yield* query('SELECT ?g { GRAPH ?g { <urn:a> ?p ?o } }')).toContain('urn:g');
    }),
  );
});

layer(serve({ queryTimeout: '300 millis' }), { excludeTestServices: true })(
  'a server with workers and a timeout',
  (test) => {
    test.effect('answers 503 to a query that takes too long', () =>
      Effect.gen(function* () {
        const response = yield* send('query', ENDLESS);
        expect(response.status).toBe(503);
        expect(yield* response.text).toContain('exceeded the time limit');
        expect(yield* query('ASK {}', 'application/sparql-results+json')).toContain('true');
      }),
    );
  },
);

layer(
  serve({
    engine: {
      functions: Functions.registry({ 'urn:shout': () => Term.literal('HERE') }),
      service: () => Stream.empty,
    },
  }),
  { excludeTestServices: true },
)('a server with workers and functions of its own', (test) => {
  test.effect('runs the queries that need them on the main thread', () =>
    Effect.gen(function* () {
      expect(yield* query('SELECT (<urn:shout>(1) AS ?x) {}')).toContain('HERE');
      expect(
        yield* query('SELECT ?x { { SELECT ?x { BIND(CONCAT(<urn:shout>(), "!") AS ?x) } } }'),
      ).toContain('HERE!');
      const remote = yield* send('query', 'SELECT * { SERVICE <urn:remote> { ?s ?p ?o } }');
      expect(remote.status).toBe(200);
    }),
  );
});

// -----------------------------------------------------------------------------
// The pool
// -----------------------------------------------------------------------------

const ask = (text: string) => ({
  method: 'POST',
  url: 'http://localhost/sparql',
  headers: { 'content-type': 'application/sparql-query', accept: 'text/csv' },
  body: text,
});

const bytesOf = (pool: WorkerPool.WorkerPool, text: string) =>
  Effect.scoped(
    Effect.flatMap(pool.handle(ask(text)), ({ body }) =>
      Predicate.isTagged(body, 'Stream')
        ? Stream.mkString(Stream.decodeText(Stream.orDie(body.stream)))
        : Effect.succeed(''),
    ),
  );

const makePool = (size: number, data = people) =>
  Effect.gen(function* () {
    const replicated = yield* ReplicatedStore.make(data);
    const pool = yield* WorkerPool.make(size, { options: {}, engine: {} }, replicated);

    return { pool, store: replicated.store };
  });

const queriesOf = (pool: WorkerPool.WorkerPool) => pool.workers().map(({ queries }) => queries);

/** How busy each worker's event loop is over the next 200 ms, from 0 to 1. */
const busy = (pool: WorkerPool.WorkerPool) =>
  Effect.gen(function* () {
    const before = pool.workers().map(({ worker }) => ({
      worker,
      from: worker.performance.eventLoopUtilization(),
    }));
    yield* Effect.sleep('200 millis');

    return before.map(
      ({ worker, from }) => worker.performance.eventLoopUtilization(from).utilization,
    );
  });

describe('WorkerPool', () => {
  it.live('spreads queries over the workers, and stops one whose client has gone', () =>
    Effect.gen(function* () {
      const { pool } = yield* makePool(2);
      const clients = yield* Effect.all(
        Array.replicate(Effect.forkChild(bytesOf(pool, ENDLESS)), 2),
        { concurrency: 1 },
      );
      yield* eventually(() => expect(queriesOf(pool)).toEqual([1, 1]));
      expect((yield* busy(pool)).every((share) => share > 0.5)).toBe(true);
      yield* Fiber.interruptAll(clients);
      expect(queriesOf(pool)).toEqual([0, 0]);
      yield* Effect.sleep('200 millis');
      expect((yield* busy(pool)).every((share) => share < 0.2)).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live('holds a worker back while the client does not read', () =>
    Effect.gen(function* () {
      const { pool } = yield* makePool(1);
      const response = yield* pool.handle(ask('SELECT * { ?a ?b ?c . ?d ?e ?f }'));
      yield* Effect.sleep('300 millis');
      // Nine million rows would take far longer, if it were still producing them.
      expect((yield* busy(pool)).every((share) => share < 0.2)).toBe(true);
      expect(response.status).toBe(200);
    }).pipe(Effect.scoped),
  );

  it.live('fails the queries of a worker that stops, and replaces it with current data', () =>
    Effect.gen(function* () {
      const { pool, store } = yield* makePool(1);
      yield* store.insert([Term.quad(ex('late'), ex('name'), Term.literal('Late'))]);
      const running = yield* Effect.forkChild(Effect.flip(bytesOf(pool, ENDLESS)));
      yield* eventually(() => expect(queriesOf(pool)).toEqual([1]));
      const [stopped] = pool.workers();
      yield* Effect.tryPromise({
        try: async () => stopped?.worker.terminate(),
        catch: (error) => new EvaluationError({ message: String(error) }),
      });
      expect((yield* Fiber.join(running)).message).toContain('stopped');
      yield* eventually(() => {
        expect(pool.workers()).toHaveLength(1);
        expect(pool.workers()[0]?.worker).not.toBe(stopped?.worker);
      });
      expect(yield* bytesOf(pool, 'SELECT ?n { <http://example.org/late> ?p ?n }')).toContain(
        'Late',
      );
      // The replacement hears of later changes too.
      yield* store.insert([Term.quad(ex('later'), ex('name'), Term.literal('Later'))]);
      expect(yield* bytesOf(pool, 'SELECT ?n { <http://example.org/later> ?p ?n }')).toContain(
        'Later',
      );
    }).pipe(Effect.scoped),
  );
});

describe('ReplicatedStore', () => {
  it.effect('carries every kind of term and change', () =>
    Effect.sync(() => {
      const graph = ex('g');
      const quads = [
        Term.quad(ex('s'), ex('p'), Term.literal('chat', 'fr')),
        Term.quad(ex('s'), ex('p'), Term.literal('x', { language: 'ar', direction: 'rtl' }), graph),
        Term.quad(ex('s'), ex('p'), Term.triple(ex('a'), ex('b'), Term.literal('1', ex('type')))),
      ];
      const clear: Changes.Change = { _tag: 'Clear', graph: Term.defaultGraph };
      const changes: ReadonlyArray<Changes.Change> = [
        { _tag: 'Insert', quads },
        { _tag: 'Delete', quads: [] },
        { _tag: 'Create', graph },
        { _tag: 'Drop', graph },
        clear,
      ];
      expect(Changes.decode(Changes.encode(changes))).toEqual(changes);
      // The one difference, so that no blank node a worker makes has the same label.
      const blank = Changes.encode([{ _tag: 'Drop', graph: Term.blankNode('b0') }]);
      expect(Changes.decode(blank)).toEqual([{ _tag: 'Drop', graph: Term.blankNode('db0') }]);
    }),
  );

  it.effect('tells replicas of a transaction once, when it commits', () =>
    Effect.gen(function* () {
      const replicated = yield* ReplicatedStore.make();
      const engine = Engine.make(replicated.store);
      const heard: Array<ReadonlyArray<Changes.Change>> = [];
      yield* replicated.attach(() => ({
        listener: (bytes) => heard.push(Changes.decode(bytes)),
      }));
      yield* engine.update('INSERT DATA { <urn:a> <urn:b> 1 } ; CREATE GRAPH <urn:g>');
      expect(heard.map((batch) => batch.map(({ _tag }) => _tag))).toEqual([['Insert', 'Create']]);
      // The second operation fails, so the first is undone.
      yield* Effect.flip(engine.update('INSERT DATA { <urn:c> <urn:d> 1 } ; CREATE GRAPH <urn:g>'));
      expect(heard).toHaveLength(1);
      yield* replicated.store
        .transaction(Effect.andThen(replicated.store.clear(Term.defaultGraph), Effect.interrupt))
        .pipe(Effect.exit);
      expect(heard).toHaveLength(1);
    }),
  );

  it.effect('starts a replica with the empty graphs that exist', () =>
    Effect.gen(function* () {
      const replicated = yield* ReplicatedStore.make(people);
      yield* replicated.store.createGraph(ex('kept'));
      yield* replicated.store.createGraph(ex('dropped'));
      yield* replicated.store.dropGraph(ex('dropped'));
      const replica = yield* Store.makeMemory();
      const { first } = yield* replicated.attach((snapshot) => ({
        first: Changes.decode(snapshot),
        listener: () => {},
      }));
      yield* ReplicatedStore.apply(replica, first);
      expect(yield* replica.hasGraph(ex('kept'))).toBe(true);
      expect(yield* replica.hasGraph(ex('dropped'))).toBe(false);
      expect((yield* replica.snapshot).size).toBe(people.size);
      expect(Option.isSome(Array.head(first))).toBe(true);
    }),
  );
});

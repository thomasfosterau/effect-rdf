/**
 * Benchmarks the Node SPARQL server over HTTP. The server runs in a child
 * process, so the client doesn't compete with it for the event loop.
 *
 *   node --experimental-strip-types bench/server.ts [--people 10000] [--seconds 1]
 *     [--concurrency 16] [--workers 0] [--only <part of a workload's name>]
 *
 * First a light query alone, then beside clients that send a heavy one. Then
 * each workload from one connection, and from `--concurrency` of them.
 * `--workers` gives the server a pool of worker threads.
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Schema from 'effect/Schema';
import * as HttpServer from 'effect/http/HttpServer';
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import { type ChildProcess, fork } from 'node:child_process';
import * as http from 'node:http';
import { parseArgs } from 'node:util';
import * as Dataset from '@thomasfosterau/effect-rdf/Dataset';
import * as Term from '@thomasfosterau/effect-rdf/Term';
import * as NodeSparqlServer from '../src/NodeSparqlServer.ts';

const { values: flags } = parseArgs({
  options: {
    people: { type: 'string', default: '10000' },
    seconds: { type: 'string', default: '1' },
    concurrency: { type: 'string', default: '16' },
    workers: { type: 'string', default: '0' },
    only: { type: 'string', default: '' },
    serve: { type: 'boolean', default: false },
  },
});
const people = Number(flags.people);
const seconds = Number(flags.seconds);
const concurrency = Number(flags.concurrency);
const workers = Number(flags.workers);

// -----------------------------------------------------------------------------
// The server process
// -----------------------------------------------------------------------------

const EX = 'http://example.org/';
const ex = (local: string) => Term.namedNode(`${EX}${local}`);
const XSD_INTEGER = Term.namedNode('http://www.w3.org/2001/XMLSchema#integer');
const RDF_TYPE = Term.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type');

/** Per person: a type, a name, an age, a city and two `knows` links; a tenth are also in a named graph of their own. */
const dataset = () =>
  Dataset.fromIterable(
    Array.makeBy(people, (index) => {
      const person = ex(`p${index}`);
      return [
        Term.quad(person, RDF_TYPE, ex('Person')),
        Term.quad(person, ex('name'), Term.literal(`Person number ${index}`)),
        Term.quad(person, ex('age'), Term.literal(String(index % 80), XSD_INTEGER)),
        Term.quad(person, ex('city'), ex(`city${index % 100}`)),
        Term.quad(person, ex('knows'), ex(`p${(index * 7 + 1) % people}`)),
        Term.quad(person, ex('knows'), ex(`p${(index * 13 + 5) % people}`)),
        ...(index % 10 === 0
          ? [Term.quad(person, ex('name'), Term.literal(`Person ${index}`), ex(`g${index}`))]
          : []),
      ];
    }).flat(),
  );

const serve = Layer.launch(
  Layer.effectDiscard(
    HttpServer.addressFormattedWith((address) =>
      Effect.sync(() => {
        // Any message asks for the memory in use, in MB.
        process.on('message', () => process.send?.(process.memoryUsage().rss / 1e6));
        process.send?.(new URL(address).port);
      }),
    ),
  ).pipe(
    Layer.provide(
      Layer.suspend(() =>
        NodeSparqlServer.layerMemory({
          port: 0,
          host: '127.0.0.1',
          logging: false,
          data: dataset(),
          workers,
        }),
      ),
    ),
  ),
);

// -----------------------------------------------------------------------------
// The client
// -----------------------------------------------------------------------------

interface Request {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

interface Workload {
  readonly name: string;
  readonly request: (index: number) => Request;
}

const JSON_RESULTS = 'application/sparql-results+json';

const query = (
  name: string,
  text: string | ((index: number) => string),
  accept = JSON_RESULTS,
) => ({
  name,
  request: (index: number): Request => ({
    method: 'POST',
    path: '/sparql',
    headers: { 'content-type': 'application/sparql-query', accept },
    body: `PREFIX : <${EX}> ${Predicate.isString(text) ? text : text(index)}`,
  }),
});

const update = (name: string, text: (index: number) => string) => ({
  name,
  request: (index: number): Request => ({
    method: 'POST',
    path: '/sparql',
    headers: { 'content-type': 'application/sparql-update' },
    body: `PREFIX : <${EX}> ${text(index)}`,
  }),
});

const everyone = 'SELECT ?s ?name ?age { ?s :name ?name ; :age ?age }';
const uploaded = Array.makeBy(
  1000,
  (index) => `<${EX}u${index}> <${EX}name> "Uploaded ${index}" .\n`,
).join('');

const light = query('light', (index) => `SELECT * { :p${index % people} ?p ?o }`);
const heavy = query(
  'heavy',
  'SELECT ?city (AVG(?age) AS ?a) { ?s :city ?city ; :age ?age } GROUP BY ?city',
);

const workloads: ReadonlyArray<Workload> = [
  query('ask', (index) => `ASK { :p${index % people} :knows ?o }`),
  query('lookup', (index) => `SELECT * { :p${index % people} ?p ?o }`),
  query(
    'two-hop join',
    (index) => `SELECT ?name { :p${index % people} :knows/:knows ?x . ?x :name ?name }`,
  ),
  query(
    'type + city join',
    (index) => `SELECT ?s ?name { ?s a :Person ; :city :city${index % 100} ; :name ?name }`,
  ),
  query('limit', 'SELECT * { ?s a :Person ; :name ?name } LIMIT 10'),
  query('filter scan', 'SELECT ?s { ?s :age ?age FILTER (?age > 78) }'),
  query('regex scan', 'SELECT ?s { ?s :name ?n FILTER REGEX(?n, "99$") }'),
  query(
    'optional',
    'SELECT * { ?s :city :city1 OPTIONAL { ?s :knows ?k . ?k :age ?a FILTER (?a > 40) } }',
  ),
  query('not exists', 'SELECT ?s { ?s :age 5 FILTER NOT EXISTS { ?x :knows ?s } }'),
  query(
    'not exists, 2 patterns',
    'SELECT ?s { ?s :age 5 FILTER NOT EXISTS { ?x a :Person . ?x :knows ?s . ?x :age 200 } }',
  ),
  query('path closure', (index) => `SELECT (COUNT(*) AS ?n) { :p${index % people} :knows* ?x }`),
  query('group by', 'SELECT ?city (AVG(?age) AS ?a) { ?s :city ?city ; :age ?age } GROUP BY ?city'),
  query('order by limit', 'SELECT ?s ?name { ?s :name ?name } ORDER BY DESC(?name) LIMIT 10'),
  query('distinct', 'SELECT DISTINCT ?city { ?s :city ?city }'),
  query('graph <iri>', (index) => `SELECT * { GRAPH :g${(index * 10) % people} { ?s ?p ?o } }`),
  query('graph ?g', 'SELECT ?g (COUNT(*) AS ?n) { GRAPH ?g { ?s :name ?name } } GROUP BY ?g'),
  query('all rows, JSON', everyone),
  query('all rows, XML', everyone, 'application/sparql-results+xml'),
  query('all rows, TSV', everyone, 'text/tab-separated-values'),
  query('construct, N-Triples', 'CONSTRUCT WHERE { ?s :name ?n }', 'application/n-triples'),
  query('construct, Turtle', 'CONSTRUCT WHERE { ?s :name ?n }', 'text/turtle'),
  {
    name: 'graph store GET',
    request: () => ({
      method: 'GET',
      path: '/rdf-graph-store?default',
      headers: { accept: 'application/n-triples' },
      body: '',
    }),
  },
  // The writes come last, as they change the data.
  update('insert data', (index) => `INSERT DATA { :new${index} :name "New ${index}" }`),
  update(
    'delete/insert',
    (index) =>
      `DELETE { :p${index % people} :age ?a } INSERT { :p${index % people} :age ${index % 80} } WHERE { :p${index % people} :age ?a }`,
  ),
  {
    name: 'graph store PUT',
    request: (index) => ({
      method: 'PUT',
      path: `/rdf-graph-store?graph=${encodeURIComponent(`${EX}upload${index % 10}`)}`,
      headers: { 'content-type': 'application/n-triples' },
      body: uploaded,
    }),
  },
];

class BenchmarkError extends Schema.TaggedError<
  BenchmarkError,
  { readonly brand: unique symbol }
>()('BenchmarkError', { message: Schema.String }) {}

/** Sends a request and reads its whole response: the size of the body. */
const send = (agent: http.Agent, port: string, request: Request) =>
  Effect.callback<number, BenchmarkError>((resume) => {
    const fail = (message: string) => resume(Effect.fail(new BenchmarkError({ message })));
    const { body, ...options } = request;
    const outgoing = http.request({ agent, port, host: '127.0.0.1', ...options }, (response) => {
      let bytes = 0;
      response.on('data', (chunk: Uint8Array) => {
        bytes += chunk.length;
      });
      response.on('error', (error) => fail(error.message));
      response.on('end', () => {
        const status = response.statusCode ?? 0;
        if (status >= 200 && status < 300) resume(Effect.succeed(bytes));
        else fail(`HTTP ${status} for ${body}`);
      });
    });
    outgoing.on('error', (error) => fail(error.message));
    outgoing.end(body);
  });

/** Sends a workload's requests from `clients` connections, each as soon as its last is answered. */
const measure = (port: string, workload: Workload, clients: number) =>
  Effect.gen(function* () {
    const agent = new http.Agent({ keepAlive: true, maxSockets: clients });
    let count = 0;
    let bytes = 0;
    const run = (ms: number) =>
      Effect.gen(function* () {
        const start = performance.now();
        const samples: Array<number> = [];
        const client = Effect.repeat(
          Effect.gen(function* () {
            const sent = performance.now();
            bytes = yield* send(agent, port, workload.request(count++));
            samples.push(performance.now() - sent);
          }),
          { while: () => performance.now() < start + ms },
        );
        yield* Effect.all(Array.replicate(client, clients), { concurrency: 'unbounded' });

        return { samples, elapsed: performance.now() - start };
      });
    // Warm up first.
    yield* run(seconds * 500);
    const { samples, elapsed } = yield* run(seconds * 1000);

    agent.destroy();
    const sorted = Array.sort(samples, Order.Number);
    const quantile = (fraction: number) =>
      sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
    return {
      rate: (samples.length * 1000) / elapsed,
      p50: quantile(0.5),
      p99: quantile(0.99),
      bytes,
    };
  });

/** The server in a child process, killed when the scope closes, and its port. */
const server = Effect.acquireRelease(
  Effect.sync(() =>
    fork(import.meta.filename, [...process.argv.slice(2), '--serve'], {
      execArgv: process.execArgv,
    }),
  ),
  (child) => Effect.sync(() => child.kill()),
).pipe(
  Effect.flatMap((child) =>
    Effect.callback<{ child: ChildProcess; port: string }, BenchmarkError>((resume) => {
      child.once('message', (port) => {
        if (Predicate.isString(port)) resume(Effect.succeed({ child, port }));
      });
      child.once('exit', () =>
        resume(Effect.fail(new BenchmarkError({ message: 'The server exited' }))),
      );
    }),
  ),
);

const row = (name: string, cells: ReadonlyArray<string>) =>
  console.log(name.padEnd(24) + cells.map((cell) => cell.padStart(12)).join(''));

/** The memory the server process uses, its workers included. */
const memory = (child: ChildProcess) =>
  Effect.callback<number>((resume) => {
    child.once('message', (megabytes) => resume(Effect.succeed(Number(megabytes))));
    child.send('memory');
  });

/** A light query from one client, alone and beside clients that keep sending a heavy one. */
const beside = (port: string) =>
  Effect.gen(function* () {
    row('light beside heavy', ['heavy/s', 'light/s', 'p50 ms', 'p99 ms']);
    yield* Effect.forEach(
      [0, 1, concurrency],
      (clients) =>
        Effect.gen(function* () {
          const [heavies, lights] = yield* Effect.all(
            [
              clients === 0 ? Effect.succeed({ rate: 0 }) : measure(port, heavy, clients),
              measure(port, light, 1),
            ],
            { concurrency: 'unbounded' },
          );
          row(`  ${clients} heavy clients`, [
            heavies.rate.toFixed(1),
            lights.rate.toFixed(1),
            lights.p50.toFixed(2),
            lights.p99.toFixed(2),
          ]);
        }),
      { concurrency: 1, discard: true },
    );
  });

const benchmark = Effect.gen(function* () {
  const { child, port } = yield* server;
  // The first match builds the dataset's indexes.
  const start = performance.now();
  yield* send(http.globalAgent, port, query('', 'ASK { ?s :name "x" }').request(0));
  console.log(`${people} people; first query ${(performance.now() - start).toFixed(0)} ms`);
  if ('light beside heavy'.includes(flags.only)) yield* beside(port);
  console.log(`${(yield* memory(child)).toFixed(0)} MB with ${workers} workers`);
  row('', ['req/s', 'p50 ms', 'p99 ms', 'kB', `req/s x${concurrency}`, `p99 ms x${concurrency}`]);
  yield* Effect.forEach(
    workloads.filter(({ name }) => name.includes(flags.only)),
    (workload) =>
      Effect.gen(function* () {
        const one = yield* measure(port, workload, 1);
        const many = yield* measure(port, workload, concurrency);
        row(workload.name, [
          one.rate.toFixed(1),
          one.p50.toFixed(2),
          one.p99.toFixed(2),
          (one.bytes / 1000).toFixed(1),
          many.rate.toFixed(1),
          many.p99.toFixed(1),
        ]);
      }),
    { concurrency: 1, discard: true },
  );
}).pipe(Effect.scoped);

if (flags.serve) NodeRuntime.runMain(serve);
else NodeRuntime.runMain(benchmark);

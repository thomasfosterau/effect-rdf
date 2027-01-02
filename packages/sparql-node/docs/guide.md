# Guide

## Serving data

```ts
import { Layer } from 'effect';
import { NodeRuntime } from '@effect/platform-node';
import { Dataset } from '@thomasfosterau/effect-rdf';
import { NodeSparqlServer } from '@thomasfosterau/effect-sparql-node';

const data: Dataset.Dataset = /* … */ Dataset.empty;

// SPARQL endpoint on /sparql, graph store on /rdf-graph-store.
const Server = NodeSparqlServer.layerMemory({
  port: 3030,
  data,
  queryTimeout: '30 seconds',
  maxResults: 100_000,
  cors: true,
});

Layer.launch(Server).pipe(NodeRuntime.runMain);
```

With your own store or engine (e.g. a SQL backend), provide the
`SparqlEngine`, `QuadStore` and `Serialization.Formats` services:

```ts
import { Layer } from 'effect';
import { Engine, ServerFormats, Store } from '@thomasfosterau/effect-rdf/sparql';
import { NodeSparqlServer } from '@thomasfosterau/effect-sparql-node';

const Server = NodeSparqlServer.layer({ port: 3030, readOnly: true }).pipe(
  Layer.provide(Engine.layer({ unionDefaultGraph: true })),
  Layer.provide(Store.layerMemory()),
  Layer.provide(ServerFormats.layer),
);
```

`NodeSparqlServer` takes the options of `SparqlServer` (see [effect-rdf's SPARQL guide](../../core/docs/sparql.md)) plus `port` and `host`. To mount the routes into a server of your own,
or to serve them on another platform, use `SparqlServer.layerRoutes`,
`SparqlServer.handler` or `SparqlServer.layerServe` from
`@thomasfosterau/effect-rdf/sparql`.

## Worker threads

Evaluating a query takes the main thread, so by default heavy queries run one
after another and light ones wait behind them. `workers` gives an in-memory
server a pool of worker threads to run queries on:

```ts
import { NodeSparqlServer } from '@thomasfosterau/effect-sparql-node';

const Server = NodeSparqlServer.layerMemory({ port: 3030, workers: 3 });
```

- **Consistency.** Updates and Graph Store writes run on the main thread, and
  each commit is copied to every worker before it is answered. A query sent
  after that answer sees the update, whichever worker takes it.
- **Limits.** `queryTimeout`, `maxResults` and a client that disconnects stop a
  query in its worker as they do on the main thread.
- **What stays on the main thread.** Updates, the Graph Store, the service
  description, and queries that call one of `engine.functions` or use `SERVICE`
  with an `engine.service` handler: a function can't be sent to a worker.
- **Crashes.** When a worker stops (out of memory, say), the queries it was
  answering fail, with a `500` if the response hasn't started, and another
  takes its place with the current data. While none is running, queries get a
  `503`.
- **Traces and logs.** A worker has no access to the tracer and loggers you
  provide, so the engine's own spans are missing for the queries it runs. The
  HTTP request's span and log line are there as before.
- **Bundlers.** A worker is started from its own file in this package, which a
  bundler doesn't follow: leave the package external.

`bench/server.ts` with 10,000 people (about 60,000 quads), Node 22 and 4 cores,
which the client shares. The heavy query is a `GROUP BY` over 10,000 people; the
light one reads one subject, from a connection of its own. Two runs each:

| Workers | Heavy clients | Heavy queries/s | Light query p50 | Light query p99 | Process memory |
| ------- | ------------- | --------------- | --------------- | --------------- | -------------- |
| 0       | 0             | –               | 0.9–1.1 ms      | 3.5–3.9 ms      |                |
| 0       | 8             | 44–47           | 37–39 ms        | 73–97 ms        | 480–500 MB     |
| 1       | 0             | –               | 1.7–2.3 ms      | 4.3–4.9 ms      |                |
| 1       | 8             | 51–57           | 31–35 ms        | 53–80 ms        | 600 MB         |
| 3       | 0             | –               | 2.6–2.8 ms      | 5.7–6.1 ms      |                |
| 3       | 8             | 93–109          | 14–16 ms        | 30–36 ms        | 1,240 MB       |

So workers pay off when heavy queries overlap, and cost a little when they don't:
a light query on an idle server takes about a millisecond longer, and small
updates from 8 clients run at about half the rate, as each goes to every worker.
Leave a core for the main thread.

Under load each worker added 120 to 250 MB here. At rest, one holding 60,000
quads has a heap of about 80 MB, and one holding 600,000 about 540 MB. Starting
or replacing a worker copies the whole store, which blocks the main thread: about
0.2 seconds at 60,000 quads and up to 2.5 at 600,000.

## HttpApi definition and OpenAPI

`SparqlApi` describes both protocols as an Effect `HttpApi`, so the
endpoints, their parameters, request and response media types and error
statuses are typed and documented in one place:

- group `sparql`: `query` (`GET` with `query`, `default-graph-uri`,
  `named-graph-uri`; without `query` it answers the service description) and
  `post` (`POST` with an `application/x-www-form-urlencoded`,
  `application/sparql-query` or `application/sparql-update` body; `200` with
  results or `204` after an update);
- group `graphStore`: `get`, `head`, `put`, `post` and `delete` with
  `graph=<iri>` or `default`, bodies under every RDF media type of
  `ServerFormats.codecs`;
- responses are byte streams listing every format
  (`SparqlApi.queryMediaTypes`, `SparqlApi.rdfMediaTypes`); errors are
  `text/plain` messages decoded into `ProtocolErrors.ProtocolError` at `400`, `403`,
  `404`, `405`, `406`, `415`, `500` and `503`.

`SparqlApi.make({ path, graphStorePath })` builds it at other paths and
`SparqlApi.openApi(api)` returns its OpenAPI document.

`SparqlApiBuilder.layerRoutes(options)` serves it with `HttpApiBuilder`. Its
handlers are raw (`handleRaw`) and run the same code as `SparqlServer`:
`Accept` is negotiated and bodies are read by the protocol internals, so
statuses, headers and messages are identical. Methods the API does not
declare (`405` with `Allow`), CORS preflights and graphs identified directly
by a URL below the graph store go to plain `HttpRouter` fallback routes, and
the `SparqlApi.SchemaFallback` middleware hands a request whose parameters
fail the API's schemas (e.g. a repeated `query`) to the protocol handler, so
it gets the protocol's own `400`. The conformance suites run against both
servers. `effect/http-api` is `@stability unstable` in Effect 4.

```ts
import { Layer } from 'effect';
import { HttpRouter } from 'effect/http';
import { NodeHttpServer } from '@effect/platform-node';
import { createServer } from 'node:http';
import { SparqlServer } from '@thomasfosterau/effect-rdf/sparql';
import { SparqlApiBuilder } from '@thomasfosterau/effect-sparql-node';

const Main = HttpRouter.serve(SparqlApiBuilder.layerRoutes({ openapiPath: '/openapi.json' })).pipe(
  Layer.provide(SparqlServer.layerMemoryServices()),
  Layer.provide(NodeHttpServer.layer(createServer, { port: 8080 })),
);
```

`SparqlApiBuilder.layerServe(options)` is the same with request logging, and
`layerHandlers` / `layerSchemaFallback` / `layerFallback` are the pieces, for
mounting the API next to other `HttpApiBuilder` groups. The API takes the
options of `SparqlServer` except `updatePath` (updates go to the query
endpoint) and `graphStorePath: false`. `SparqlApiBuilder.makeTestClient(options)` is an
in-process `HttpClient` for the API routes.

## Command line

This package installs an `effect-sparql-server` executable
(`bin/effect-sparql-server.mjs`):

```sh
effect-sparql-server --port 3030 --cors data.ttl more.trig
effect-sparql-server --read-only --timeout 10000 --graph-per-file a.ttl b.nt
```

Files are parsed by extension with the default formats; run
`effect-sparql-server --help` for every option (the help, `--version` and
`--completions <shell>` come from `effect/cli`). (From the repository:
`pnpm --filter @thomasfosterau/effect-sparql-node start -- data.ttl`.)

Every flag can also be set by an environment variable — `SPARQL_SERVER_`
followed by the flag name in upper snake case — which suits containers. A flag
on the command line wins over the environment, which wins over the default:

| Flag                    | Environment variable                | Default            |
| ----------------------- | ----------------------------------- | ------------------ |
| `-p`, `--port`          | `SPARQL_SERVER_PORT`                | `3030`             |
| `--host`                | `SPARQL_SERVER_HOST`                | all interfaces     |
| `--path`                | `SPARQL_SERVER_PATH`                | `/sparql`          |
| `--update-path`         | `SPARQL_SERVER_UPDATE_PATH`         | the query path     |
| `--graph-store`         | `SPARQL_SERVER_GRAPH_STORE`         | `/rdf-graph-store` |
| `--no-graph-store`      | `SPARQL_SERVER_NO_GRAPH_STORE`      | `false`            |
| `--read-only`           | `SPARQL_SERVER_READ_ONLY`           | `false`            |
| `--timeout`             | `SPARQL_SERVER_TIMEOUT`             | none               |
| `--max-results`         | `SPARQL_SERVER_MAX_RESULTS`         | none               |
| `--cors`                | `SPARQL_SERVER_CORS`                | `false`            |
| `--compress`            | `SPARQL_SERVER_COMPRESS`            | `false`            |
| `--union-default-graph` | `SPARQL_SERVER_UNION_DEFAULT_GRAPH` | `false`            |
| `--graph-per-file`      | `SPARQL_SERVER_GRAPH_PER_FILE`      | `false`            |
| `--workers`             | `SPARQL_SERVER_WORKERS`             | `0`                |
| `--base-url`            | `SPARQL_SERVER_BASE_URL`            | the request origin |

```sh
SPARQL_SERVER_PORT=8080 SPARQL_SERVER_READ_ONLY=true effect-sparql-server data.ttl
```

Programmatically, `Cli.command` is the `effect/cli` command, `Cli.parse(argv)`
validates arguments (and the environment) into `Cli.Arguments`, and
`Cli.run(argv, { version })` runs the server.

## Derived client

`SparqlApiClient.make(options)` derives a client with `HttpApiClient` from
the server's `SparqlApi` definition (above): one typed method
per endpoint (`client.sparql.query`, `client.sparql.post`,
`client.graphStore.get` / `head` / `put` / `post` / `delete`), returning
response bodies as byte streams and failing with the server's
`ProtocolErrors.ProtocolError` (with the status and message) on error statuses. The
helpers send the common requests and parse the bodies with `ResultsStream`
and `ClientFormats.defaults`:

```ts
import { Effect, Stream } from 'effect';
import { FetchHttpClient } from 'effect/http';
import { SparqlApiClient } from '@thomasfosterau/effect-sparql-node';

const program = Effect.gen(function* () {
  const client = yield* SparqlApiClient.SparqlApiClient;
  // Raw: the generated method, with `responseMode` to see the response.
  const [body, response] = yield* client.sparql.query({
    query: { query: 'ASK {}' },
    headers: { accept: 'application/sparql-results+json' },
    responseMode: 'decoded-and-response',
  });
  // Parsed: SELECT / ASK events, CONSTRUCT graphs, updates, Graph Store.
  const events = yield* Stream.runCollect(SparqlApiClient.results(client, 'SELECT * { ?s ?p ?o }'));
  yield* SparqlApiClient.update(client, 'INSERT DATA { <urn:a> <urn:b> <urn:c> }');
  yield* SparqlApiClient.writeGraph(client, { graph: 'urn:g' }, '<urn:a> <urn:b> "c" .');
  return yield* SparqlApiClient.readGraph(client, { graph: 'urn:g' });
}).pipe(
  Effect.provide(SparqlApiClient.layer({ baseUrl: 'https://example.org' })),
  Effect.provide(FetchHttpClient.layer),
);
```

`options.paths` targets a server at other paths and `transformClient` adds
retries or authentication. Direct bodies are tagged payloads
(`{ _tag: 'DirectQuery', query }`, `{ _tag: 'DirectUpdate', update }`),
forms are plain records, and Graph Store bodies are `{ mediaType, document }`.
It works against `SparqlServer.handler` too: the definition describes the
same protocol. `effect/http-api` is `@stability unstable` in Effect 4.

## Conformance

The SPARQL 1.1 Protocol suites (`.test-suites/rdf-tests/sparql/sparql11`, or
`$RDF_TEST_SUITES`) run in-process (`test/ProtocolConformance.test.ts`), once
against `SparqlServer.handler` and once against the `SparqlApi` routes, with
the same results: Protocol 34 / 34, Graph Store Protocol 14 / 14, Service
Description 3 / 3 (the deprecated `http-rdf-update` suite is skipped). The
tests of `SparqlApi`, `SparqlApiClient` (against both servers), the CLI and
the Node server sit beside it in `test/`.

// node --experimental-strip-types effect-rdf.mjs <sqlite|postgres> <directory of data.ttl and queries> <directory for the database>
// PostgreSQL is the database at $DATABASE_URL, in tables of its own that are dropped at the end.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const core = process.env.EFFECT_RDF ?? new URL('../../packages/core', import.meta.url).pathname;
// The library's own copy of Effect: a second one would have services of its own
const { resolve } = createRequire(`${core}/package.json`);
const Effect = await import(resolve('effect/Effect'));
const Layer = await import(resolve('effect/Layer'));
const Redacted = await import(resolve('effect/Redacted'));
const SqlClient = await import(resolve('effect/sql/SqlClient'));
const PgClient = await import(resolve('@effect/sql-pg/PgClient'));
const SqliteClient = await import(resolve('@effect/sql-sqlite-node/SqliteClient'));
const { Turtle } = await import(`${core}/src/turtle/index.ts`);
const { Engine, Results } = await import(`${core}/src/sparql/index.ts`);
const { SqlStore } = await import(`${core}/src/sparql/sql/index.ts`);

const [, , kind, source, database] = process.argv;
const BUDGET = 1000;

const clientLayer =
  kind === 'sqlite'
    ? SqliteClient.layer({ filename: `${database}/effect-rdf.db` })
    : PgClient.layer({ url: Redacted.make(process.env.DATABASE_URL) });

const program = Effect.gen(function* () {
  const store = yield* SqlStore.SqlStore;
  const client = yield* SqlClient.SqlClient;
  yield* store.insert([]);
  const start = performance.now();
  const { dataset } = yield* Turtle.parse(readFileSync(`${source}/data.ttl`, 'utf8'));
  yield* store.insert(dataset);
  console.log(`load\t${performance.now() - start}\t0`);
  const engine = Engine.make(store);
  for (const file of readdirSync(`${source}/queries`)) {
    const select = engine
      .select(readFileSync(`${source}/queries/${file}`, 'utf8'))
      .pipe(Effect.flatMap(Results.collect));
    const times = [];
    let count = 0;
    const began = performance.now();
    while (times.length < 15 || performance.now() - began < BUDGET) {
      const from = performance.now();
      count = (yield* select).bindings.length;
      times.push(performance.now() - from);
      if (times.length >= 3 && performance.now() - began > 4 * BUDGET) break;
    }
    const warm = times.slice(Math.min(5, Math.floor(times.length / 3)));
    const median = warm.toSorted((left, right) => left - right)[warm.length >> 1];
    console.log(`${file.replace('.rq', '')}\t${median}\t${count}`);
  }
  for (const table of Object.values(store.tables)) yield* client.unsafe(`DROP TABLE ${table}`);
});

const tables = SqlStore.layer({ tablePrefix: `compare_${process.pid}_` });
await Effect.runPromise(program.pipe(Effect.provide(tables.pipe(Layer.provideMerge(clientLayer)))));
process.exit(0);

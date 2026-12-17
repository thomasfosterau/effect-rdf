/**
 * Bulk-loads a synthetic social graph into an in-memory SQLite `SqlStore`, then times a
 * join + filter + count pushed down to SQL.
 *
 *   node --experimental-strip-types bench/sparql/sql.ts [triples]
 */
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';
import * as SqliteClient from '@effect/sql-sqlite-node/SqliteClient';
import * as Term from '@thomasfosterau/effect-rdf/Term';
import * as Xsd from '@thomasfosterau/effect-rdf/Xsd';
import * as Engine from '../../src/sparql/Engine.ts';
import * as SqlStore from '../../src/sparql/sql/SqlStore.ts';

const triples = Number(process.argv[2] ?? 100_000);
const people = Math.floor(triples / 4);
const ex = (local: string) => Term.namedNode(`http://example.org/${local}`);
const data = Arr.flatMap(
  Arr.makeBy(people, (i) => i),
  (i) => [
    Term.quad(ex(`person/${i}`), ex('name'), Term.literal(`Person ${i}`)),
    Term.quad(ex(`person/${i}`), ex('age'), Xsd.integer(i % 90)),
    Term.quad(ex(`person/${i}`), ex('knows'), ex(`person/${(i * 7 + 1) % people}`)),
    Term.quad(ex(`person/${i}`), ex('type'), ex(i % 3 === 0 ? 'Student' : 'Employee')),
  ],
);

const program = Effect.fn('program')(function* () {
  const store = yield* SqlStore.SqlStore;
  const loadStart = performance.now();
  yield* store.insert(data);
  console.log(`load      ${data.length} triples  ${(performance.now() - loadStart).toFixed(0)} ms`);

  const queryStart = performance.now();
  const result = yield* Engine.make(store).select(`
    PREFIX ex: <http://example.org/>
    SELECT (COUNT(*) AS ?n) WHERE {
      ?a ex:knows ?b . ?b ex:type ex:Student . ?a ex:age ?age FILTER(?age >= 18 && ?age < 30)
    }`);
  yield* Stream.runDrain(result.bindings);
  console.log(`query     join + filter + count  ${(performance.now() - queryStart).toFixed(0)} ms`);
});

await Effect.runPromise(
  program().pipe(
    Effect.provide(
      SqlStore.layer().pipe(Layer.provide(SqliteClient.layer({ filename: ':memory:' }))),
    ),
  ),
);

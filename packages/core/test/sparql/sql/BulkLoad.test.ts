import { assert, describe, expect, layer } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Stream from 'effect/Stream';
import * as SqlClient from 'effect/sql/SqlClient';
import { Namespace, Term, Xsd } from '@thomasfosterau/effect-rdf';
import * as Bindings from '@thomasfosterau/effect-rdf/sparql/Bindings';
import * as Engine from '@thomasfosterau/effect-rdf/sparql/Engine';
import * as SqlStore from '../../../src/sparql/sql/SqlStore.ts';
import { layerSqlite } from './support/sqlite.ts';

const ex = Namespace.make('http://example.org/');

// Functional only: timings belong to `bench/sparql/sql.ts`.
const total = 4_000;

const triples = (): Array<Term.Quad> => {
  const people = total / 4;
  return Array.from({ length: people }, (_, index) => {
    const namedNode = ex(`person/${index}`);
    return [
      Term.quad(namedNode, ex('name'), Term.literal(`Person ${index}`)),
      Term.quad(namedNode, ex('age'), Xsd.integer(index % 90)),
      Term.quad(namedNode, ex('knows'), ex(`person/${(index * 7 + 1) % people}`)),
      Term.quad(namedNode, ex('type'), ex(index % 3 === 0 ? 'Student' : 'Employee')),
    ];
  }).flat();
};

describe('SqlStore bulk load', () => {
  layer(layerSqlite({ filename: ':memory:' }))((test) => {
    test.effect(`bulk loads ${total} triples and queries them in SQL`, () =>
      Effect.gen(function* () {
        const store = yield* SqlStore.SqlStore;
        const data = triples();
        yield* store.insert(data);
        const count = store.count ?? assert.fail('the SQL store counts quads');
        expect(yield* count({})).toBe(total);

        // Without statistics SQLite may join many patterns in an order that takes minutes.
        const sql = yield* SqlClient.SqlClient;
        const analyzed = yield* sql.unsafe('SELECT idx FROM sqlite_stat1').values;
        expect(analyzed.flat()).toContain(`${store.tables.quads}_posg`);

        const engine = Engine.make(store);
        const result = yield* engine.select(`
          PREFIX ex: <http://example.org/>
          SELECT (COUNT(*) AS ?n) WHERE {
            ?a ex:knows ?b . ?b ex:type ex:Student . ?a ex:age ?age FILTER(?age >= 18 && ?age < 30)
          }`);
        const rows = yield* Stream.runCollect(result.bindings);
        const groundTerm = Bindings.getUndefined(
          rows[0] ?? assert.fail('expected a COUNT row'),
          'n',
        );
        expect(Term.isLiteral(groundTerm) && Number(groundTerm.value) > 0).toBe(true);
      }),
    );
  });
});

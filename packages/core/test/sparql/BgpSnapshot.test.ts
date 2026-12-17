import { describe, expect, it } from '@effect/vitest';
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Stream from 'effect/Stream';
import { Dataset, Namespace, Term, Xsd } from '@thomasfosterau/effect-rdf';
import * as Bindings from '../../src/sparql/Bindings.ts';
import * as Engine from '../../src/sparql/Engine.ts';
import * as Store from '../../src/sparql/Store.ts';

const ex = Namespace.make('http://example.org/');

const people = Arr.makeBy(40, (i) => ex(`p${i}`));
const data = Dataset.make(
  ...people.flatMap((p, i) => [
    Term.quad(p, ex('knows'), people[(i * 7) % 40] ?? p),
    Term.quad(p, ex('knows'), people[(i + 1) % 40] ?? p),
    Term.quad(p, ex('age'), Xsd.integer(20 + (i % 9))),
    Term.quad(p, ex('in'), ex(`team${i % 4}`), ex(`g${i % 3}`)),
  ]),
  Term.quad(ex('p0'), ex('knows'), ex('p0')),
  Term.quad(ex('p1'), ex('knows'), ex('p2'), ex('g0')),
);

const queries = [
  'SELECT * WHERE { ?a ex:knows ?b . ?b ex:knows ?c . ?c ex:age ?n }',
  'SELECT * WHERE { ?a ex:knows ?a }',
  'SELECT * WHERE { ?a ex:knows ?b . ?b ex:knows ?a }',
  'SELECT * WHERE { ex:p3 ex:knows ?b . ?b ?p ?o }',
  'SELECT * WHERE { GRAPH ex:g0 { ?a ex:in ?t } }',
  'SELECT * WHERE { GRAPH ?g { ?a ?p ?o } }',
  'SELECT * FROM ex:g1 WHERE { ?a ex:in ?t }',
  'SELECT * FROM ex:g0 FROM ex:g1 WHERE { ?a ?p ?o }',
  'SELECT * WHERE { ?a ex:age ?n OPTIONAL { ?a ex:knows ?b . ?b ex:age ?n } }',
  'SELECT * WHERE { ?a ex:knows ?b } ORDER BY ?a ?b LIMIT 5',
];

const rows = (engine: Engine.SparqlEngineShape, query: string) =>
  Effect.gen(function* () {
    const result = yield* engine.select(`PREFIX ex: <http://example.org/> ${query}`);
    const all = yield* Stream.runCollect(result.bindings);
    return Arr.sort(
      all.map((b) =>
        Arr.sort(
          Bindings.variables(b).map(
            (v) =>
              `${v}=${Option.match(Bindings.get(b, v), { onNone: () => '', onSome: (t) => t.key })}`,
          ),
          Order.String,
        ).join(' '),
      ),
      Order.String,
    );
  });

describe('BGP over a store snapshot', () => {
  it.effect('returns what the stream-per-solution path returns', () =>
    Effect.gen(function* () {
      const store = yield* Store.makeMemory(data);
      const plain: Store.QuadStoreShape = { ...store, snapshotMatcher: undefined };
      yield* Effect.forEach(
        [false, true],
        (union) =>
          Effect.forEach(
            queries,
            (q) =>
              Effect.gen(function* () {
                const fast = yield* rows(Engine.make(store, { unionDefaultGraph: union }), q);
                const slow = yield* rows(Engine.make(plain, { unionDefaultGraph: union }), q);
                expect({ q, rows: fast }).toEqual({ q, rows: slow });
              }),
            { concurrency: 1 },
          ),
        { concurrency: 1 },
      );
    }),
  );
});

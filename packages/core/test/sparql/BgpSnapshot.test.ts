import { describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Stream from 'effect/Stream';
import { Dataset, Namespace, Term, Xsd } from '@thomasfosterau/effect-rdf';
import * as Bindings from '../../src/sparql/Bindings.ts';
import * as Engine from '../../src/sparql/Engine.ts';
import * as Store from '../../src/sparql/Store.ts';

const ex = Namespace.make('http://example.org/');

const people = Array.makeBy(40, (index) => ex(`p${index}`));
const data = Dataset.make(
  ...people.flatMap((person, index) => [
    Term.quad(person, ex('knows'), people[(index * 7) % 40] ?? person),
    Term.quad(person, ex('knows'), people[(index + 1) % 40] ?? person),
    Term.quad(person, ex('age'), Xsd.integer(20 + (index % 9))),
    Term.quad(person, ex('in'), ex(`team${index % 4}`), ex(`g${index % 3}`)),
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
  'SELECT * WHERE { ?a ex:age ?n OPTIONAL { ?b ex:age ?m . ?a ex:knows ?b FILTER (?m > ?n) } }',
  'SELECT * WHERE { ?a ex:age ?n FILTER NOT EXISTS { ?b ex:age ?m . ?a ex:knows ?b FILTER (?m > ?n) } }',
  'SELECT * WHERE { ex:p3 (ex:knows/ex:knows)* ?b }',
  'SELECT * WHERE { ?a ^ex:knows|!ex:age ?b }',
  'SELECT * WHERE { GRAPH ex:missing { ?a ?p ?o } }',
];

const rows = (engine: Engine.SparqlEngineShape, query: string) =>
  Effect.gen(function* () {
    const result = yield* engine.select(`PREFIX ex: <http://example.org/> ${query}`);
    const all = yield* Stream.runCollect(result.bindings);

    return Array.sort(
      all.map((bindings) =>
        Array.sort(
          Bindings.variables(bindings).map(
            (variable) =>
              `${variable}=${Option.match(Bindings.get(bindings, variable), { onNone: () => '', onSome: (groundTerm) => groundTerm.key })}`,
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
            (query) =>
              Effect.gen(function* () {
                const fast = yield* rows(Engine.make(store, { unionDefaultGraph: union }), query);
                const slow = yield* rows(Engine.make(plain, { unionDefaultGraph: union }), query);
                expect({ q: query, rows: fast }).toEqual({ q: query, rows: slow });
              }),
            { concurrency: 1 },
          ),
        { concurrency: 1 },
      );
    }),
  );
});

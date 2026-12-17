/** `ORDER BY … LIMIT` selects the top solutions without a full sort; the result must match sort-then-slice. */
import { expect, layer } from '@effect/vitest';
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';
import { Dataset, Term, Xsd } from '@thomasfosterau/effect-rdf';
import * as Engine from '../../src/sparql/Engine.ts';
import * as Store from '../../src/sparql/Store.ts';

const ex = (local: string) => Term.namedNode(`http://example.org/${local}`);

// Scores with many ties, in an order that is not sorted.
const data = Dataset.make(
  ...Arr.makeBy(60, (i) => Term.quad(ex(`s${i}`), ex('score'), Xsd.integer((i * 7) % 11))),
  ...Arr.makeBy(30, (i) => Term.quad(ex(`s${i * 2}`), ex('tag'), Term.literal('even'))),
);

const rows = (query: string) =>
  Effect.gen(function* () {
    const engine = yield* Engine.SparqlEngine;
    const result = yield* engine.select(`PREFIX ex: <http://example.org/>\n${query}`);
    return (yield* Stream.runCollect(result.bindings)).map((b) => b.toString());
  });

const TestLayer = Engine.layer({ baseIri: 'http://example.org/' }).pipe(
  Layer.provideMerge(Store.layerMemory(data)),
);

layer(TestLayer)('ORDER BY with LIMIT', (it) => {
  it.effect('selects exactly the slice of the full, stable sort', () =>
    Effect.gen(function* () {
      const select = 'SELECT ?s ?v WHERE { ?s ex:score ?v }';
      const cases = [
        ['ORDER BY ?v', 0, 5],
        ['ORDER BY DESC(?v)', 3, 10],
        ['ORDER BY ?v', 50, 20],
        ['ORDER BY ?v ?s', 7, 1],
      ] as const;
      const results = yield* Effect.forEach(
        cases,
        ([order, offset, limit]) =>
          Effect.all(
            [
              rows(`${select} ${order} OFFSET ${offset} LIMIT ${limit}`),
              rows(`${select} ${order}`),
            ],
            { concurrency: 1 },
          ),
        { concurrency: 1 },
      );
      results.forEach(([sliced, full], i) => {
        const [, offset, limit] = cases[i] ?? ['', 0, 0];
        expect(sliced).toEqual(full.slice(offset, offset + limit));
      });
    }),
  );

  it.effect('keeps MINUS results with an index on the right side', () =>
    Effect.gen(function* () {
      const kept = yield* rows(
        'SELECT ?s WHERE { ?s ex:score ?v MINUS { ?s ex:tag "even" } } ORDER BY ?s',
      );
      expect(kept).toHaveLength(30);
      const none = yield* rows('SELECT ?s WHERE { ?s ex:score ?v MINUS { ?x ex:tag "even" } }');
      expect(none).toHaveLength(60);
    }),
  );
});

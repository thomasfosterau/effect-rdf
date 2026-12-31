import { describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Iterable from 'effect/Iterable';
import * as Stream from 'effect/Stream';
import { Dataset, Namespace, Term, Xsd } from '@thomasfosterau/effect-rdf';
import * as Engine from '../../src/sparql/Engine.ts';
import * as Store from '../../src/sparql/Store.ts';

const ex = Namespace.make('http://example.org/');
const PEOPLE = 1000;
const data = Dataset.fromIterable(
  Array.makeBy(PEOPLE, (index) => {
    const person = ex(`p${index}`);
    return [
      Term.quad(person, ex('knows'), ex(`p${(index * 7 + 1) % PEOPLE}`)),
      Term.quad(person, ex('knows'), ex(`p${(index * 13 + 5) % PEOPLE}`)),
      Term.quad(person, ex('age'), Xsd.integer(index % 80)),
      Term.quad(person, ex('in'), ex(`team${index % 100}`)),
      Term.quad(person, ex('in'), ex('team'), ex('g')),
    ];
  }).flat(),
);

/** Runs a query, counting its solutions and the quads read from the store. */
const measure = (query: string) =>
  Effect.gen(function* () {
    const store = yield* Store.makeMemory(data);
    let read = 0;
    const counted = (quads: Iterable<Term.Quad>) =>
      Iterable.map(quads, (quad) => {
        read += 1;
        return quad;
      });
    const matcher = store.snapshotMatcher;
    const engine = Engine.make({
      ...store,
      ...(matcher !== undefined && {
        snapshotMatcher: Effect.map(
          matcher,
          (match) => (pattern: Store.QuadPattern) => counted(match(pattern)),
        ),
      }),
    });
    const result = yield* engine.select(`PREFIX ex: <http://example.org/> ${query}`);
    const rows = yield* Stream.runCount(result.bindings);

    return { rows, read };
  });

describe('the work a query does', () => {
  it.effect('starts an OPTIONAL from the variables its left side binds', () =>
    Effect.gen(function* () {
      const { rows, read } = yield* measure(
        'SELECT * { ?s ex:in ex:team1 OPTIONAL { ?s ex:knows ?k . ?k ex:age ?a } }',
      );
      expect(rows).toBe(20);
      // 10 people, 20 links and 20 ages; the ages of everyone, per person, would be 10,000.
      expect(read).toBe(50);
    }),
  );

  it.effect('starts an EXISTS from the solution it is tested for', () =>
    Effect.gen(function* () {
      const { rows, read } = yield* measure(
        'SELECT * { ?s ex:in ex:team1 FILTER EXISTS { ?k ex:age ?a . ?s ex:knows ?k } }',
      );
      expect(rows).toBe(10);
      expect(read).toBeLessThan(100);
    }),
  );

  it.effect('does not join everything for a LIMIT', () =>
    Effect.gen(function* () {
      const { rows, read } = yield* measure('SELECT * { ?s ex:age ?a ; ex:knows ?k } LIMIT 5');
      expect(rows).toBe(5);
      expect(read).toBeLessThan(200);
    }),
  );

  it.effect('lets other fibers run during a large join', () =>
    Effect.gen(function* () {
      let turns = 0;
      const other = yield* Effect.forkChild(
        Effect.forever(
          Effect.andThen(
            Effect.sync(() => {
              turns += 1;
            }),
            Effect.yieldNow,
          ),
        ),
      );
      // 100,000 solutions, in about 100 chunks.
      const { rows } = yield* measure(
        'SELECT * { { SELECT ?a { ?a ex:in ex:team1 } } ?b ex:age ?x . ?a ex:age ?z . ?c ex:in ex:team2 }',
      );
      yield* Fiber.interrupt(other);
      expect(rows).toBe(100_000);
      expect(turns).toBeGreaterThan(20);
    }),
  );
});

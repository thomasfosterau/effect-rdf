/**
 * Benchmarks the aggregates over one pattern and over groups, by the datatype of the numbers.
 * `COUNT` takes the same solutions and adds nothing up, so the rest of a line is the aggregate.
 *
 *   node --experimental-strip-types bench/sparql/aggregates.ts [people] [runs] [part of a name]
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Order from 'effect/Order';
import * as Stream from 'effect/Stream';
import * as Dataset from '@thomasfosterau/effect-rdf/Dataset';
import * as Term from '@thomasfosterau/effect-rdf/Term';
import * as Engine from '../../src/sparql/Engine.ts';
import * as Store from '../../src/sparql/Store.ts';

const people = Number(process.argv[2] ?? 50_000);
const runs = Number(process.argv[3] ?? 15);
const only = process.argv[4] ?? '';
const ex = (local: string) => Term.namedNode(`http://example.org/${local}`);
const xsd = (local: string) => Term.namedNode(`http://www.w3.org/2001/XMLSchema#${local}`);

/** The ages, in each datatype. Literals share its node, as those of a parser do. */
const columns: ReadonlyArray<
  readonly [datatype: string, lexical: (age: number) => string, node: Term.NamedNode]
> = [
  ['integer', (age) => String(age), xsd('integer')],
  ['decimal', (age) => `${age}.25`, xsd('decimal')],
  ['double', (age) => `${age}.5E0`, xsd('double')],
];

const dataset = Dataset.fromIterable(
  Array.makeBy(people, (index) => [
    Term.quad(ex(`p${index}`), ex('city'), ex(`city${index % 100}`)),
    ...columns.map(([datatype, lexical, node]) =>
      Term.quad(ex(`p${index}`), ex(datatype), Term.literal(lexical(index % 80), node)),
    ),
  ]).flat(),
);

const queries: ReadonlyArray<readonly [string, string]> = columns.flatMap(([datatype]) =>
  ['COUNT', 'SUM', 'AVG', 'MAX'].flatMap((name): ReadonlyArray<readonly [string, string]> => [
    [
      `${name} ${datatype}`,
      `PREFIX : <http://example.org/> SELECT (${name}(?n) AS ?r) { ?s :${datatype} ?n }`,
    ],
    [
      `${name} ${datatype} by city`,
      `PREFIX : <http://example.org/> SELECT ?c (${name}(?n) AS ?r) { ?s :city ?c ; :${datatype} ?n } GROUP BY ?c`,
    ],
  ]),
);

const time = Effect.fn('time')(function* (
  engine: Engine.SparqlEngineShape,
  name: string,
  query: string,
) {
  const samples = yield* Effect.forEach(
    Array.range(1, runs),
    () =>
      Effect.gen(function* () {
        const start = performance.now();
        yield* Stream.runDrain((yield* engine.select(query)).bindings);

        return performance.now() - start;
      }),
    { concurrency: 1 },
  );
  const median = Array.sort(samples, Order.Number)[Math.floor(runs / 2)] ?? 0;
  console.log(`${name.padEnd(24)} ${median.toFixed(2).padStart(8)} ms`);
});

const program = Effect.fn('program')(function* () {
  const engine = Engine.make(yield* Store.makeMemory(dataset));
  yield* Effect.forEach(
    queries.filter(([name]) => name.includes(only)),
    ([name, query]) => time(engine, name, query),
    { concurrency: 1 },
  );
});

console.log(`${people} people, median of ${runs}`);
await Effect.runPromise(program());

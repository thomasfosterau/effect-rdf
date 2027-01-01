/**
 * Differential tests: random queries over random datasets are evaluated by
 * the engine over the in-memory store and over the SQL store (SQLite), and
 * must give the same solutions (as multisets).
 */
import { assert, describe, expect, it } from '@effect/vitest';
import * as Match from 'effect/Match';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Stream from 'effect/Stream';
import * as Array from 'effect/Array';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import { Dataset, Term } from '@thomasfosterau/effect-rdf';
import * as Engine from '@thomasfosterau/effect-rdf/sparql/Engine';
import * as Store from '@thomasfosterau/effect-rdf/sparql/Store';
import * as SqlStore from '../../../src/sparql/sql/SqlStore.ts';
import { layerSqlite } from './support/sqlite.ts';
import { withLayer } from '../support/layer.ts';

// -----------------------------------------------------------------------------
// Random generation
// -----------------------------------------------------------------------------

/** A small seeded PRNG (mulberry32). */
const prng = (seed: number) => {
  let shifted = seed >>> 0;
  const next = () => {
    shifted = (shifted + 0x6d2b79f5) >>> 0;
    let currentShifted = shifted;
    currentShifted = Math.imul(currentShifted ^ (currentShifted >>> 15), currentShifted | 1);
    currentShifted ^=
      currentShifted + Math.imul(currentShifted ^ (currentShifted >>> 7), currentShifted | 61);
    return ((currentShifted ^ (currentShifted >>> 14)) >>> 0) / 4294967296;
  };
  const int = (count: number) => Math.floor(next() * count);
  const pick = <A>(xs: ReadonlyArray<A>): A => Array.getUnsafe(xs, int(xs.length));
  const chance = (position: number) => next() < position;
  return { int, pick, chance };
};

type Random = ReturnType<typeof prng>;

const EX = 'http://example.org/';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const iri = (text: string) => Term.namedNode(`${EX}${text}`);
const typed = (value: string, dt: string) => new Term.Literal(value, Term.namedNode(`${XSD}${dt}`));

const resources = ['r0', 'r1', 'r2', 'r3', 'r4'].map(iri);
const predicates = ['p0', 'p1', 'p2', 'p3'].map(iri);
const graphs = ['g0', 'g1'].map(iri);
const blanks = [Term.blankNode('b0'), Term.blankNode('b1')];

/** Literals SQL compares exactly. */
const safeLiterals: ReadonlyArray<Term.Literal> = [
  typed('1', 'integer'),
  typed('2', 'integer'),
  typed('-3', 'integer'),
  typed('01', 'integer'),
  typed('1.0', 'decimal'),
  typed('2.50', 'decimal'),
  typed('1e0', 'double'),
  typed('2.5E1', 'double'),
  typed('7', 'int'),
  Term.literal('a'),
  Term.literal('b'),
  Term.literal('abc'),
  Term.literal('Ab'),
  Term.literal(''),
  Term.literal('a', 'en'),
  Term.literal('b', 'fr'),
  Term.literal('ab', 'en-GB'),
  Term.literal('a', { language: 'ar', direction: 'rtl' }),
  typed('true', 'boolean'),
  typed('false', 'boolean'),
  typed('1', 'boolean'),
  typed('x', 'anyURI'),
  new Term.Literal('x', iri('dt')),
  typed('abc', 'integer'),
  typed('maybe', 'boolean'),
];

/** Literals that make (some) comparisons fall back to the engine. */
const riskyLiterals: ReadonlyArray<Term.Literal> = [
  typed('1.5', 'float'),
  typed('123456789012345678901234567890', 'integer'),
  typed('0.1234567890123456789', 'decimal'),
  typed('NaN', 'double'),
  typed('INF', 'double'),
  typed('2020-01-01', 'date'),
  typed('2020-01-01T00:00:00Z', 'dateTime'),
  typed('P1D', 'dayTimeDuration'),
];

const tripleTerm = Term.triple(
  Array.getUnsafe(resources, 0),
  Array.getUnsafe(predicates, 0),
  Array.getUnsafe(resources, 1),
);

const makeData = (result: Random, risky: boolean): Array<Term.Quad> => {
  const literals = risky ? [...safeLiterals, ...riskyLiterals] : safeLiterals;
  const sum = 25 + result.int(30);
  return globalThis.Array.from({ length: sum }, () => {
    const firstCurrentTripleTerm = result.chance(0.1)
      ? result.pick(blanks)
      : result.chance(0.05)
        ? tripleTerm
        : result.pick(resources);
    const namedNode = result.pick(predicates);
    const secondCurrentTripleTerm = result.chance(0.4)
      ? result.pick(resources)
      : result.chance(0.05)
        ? result.pick(blanks)
        : result.chance(0.03)
          ? tripleTerm
          : result.pick(literals);
    const defaultGraph = result.chance(0.6) ? Term.defaultGraph : result.pick(graphs);
    return Term.quad(firstCurrentTripleTerm, namedNode, secondCurrentTripleTerm, defaultGraph);
  });
};

const VARS = ['?a', '?b', '?c', '?d'];

const literalText = (literal: Term.Literal): string => literal.toString();

class QueryGen {
  fresh = 0;
  readonly r: Random;
  readonly risky: boolean;
  constructor(result: Random, risky: boolean) {
    this.r = result;
    this.risky = risky;
  }

  constant(): string {
    const result = this.r;
    const pool = this.risky ? [...safeLiterals, ...riskyLiterals] : safeLiterals;
    return result.chance(0.4) ? result.pick(resources).toString() : literalText(result.pick(pool));
  }

  operand(): string {
    return this.r.chance(0.6) ? this.r.pick(VARS) : this.constant();
  }

  expr(depth: number): string {
    const result = this.r;
    const callback = () => result.pick(VARS);
    const choice = result.int(depth > 0 ? 24 : 18);
    return Match.value(choice)
      .pipe(
        Match.when(Match.is(0, 1), () => `${this.operand()} = ${this.operand()}`),
        Match.when(2, () => `${this.operand()} != ${this.operand()}`),
        Match.when(
          Match.is(3, 4),
          () => `${this.operand()} ${result.pick(['<', '>', '<=', '>='])} ${this.operand()}`,
        ),
        Match.when(5, () => `BOUND(${callback()})`),
        Match.when(
          6,
          () =>
            `${result.pick(['isIRI', 'isBlank', 'isLiteral', 'isNumeric', 'isTRIPLE', 'hasLANG'])}(${callback()})`,
        ),
        Match.when(7, () => `sameTerm(${callback()}, ${this.operand()})`),
        Match.when(
          8,
          () =>
            `${result.pick(['STRSTARTS', 'STRENDS', 'CONTAINS'])}(${result.chance(0.5) ? `STR(${callback()})` : callback()}, ${result.pick(['"a"', '"b"', '""', '"a"@en'])})`,
        ),
        Match.when(9, () => `LANG(${callback()}) = ${result.pick(['"en"', '""', '"fr"'])}`),
        Match.when(
          10,
          () => `LANGMATCHES(LANG(${callback()}), ${result.pick(['"en"', '"*"', '"EN"'])})`,
        ),
        Match.when(
          11,
          () =>
            `DATATYPE(${callback()}) = <${XSD}${result.pick(['integer', 'string', 'boolean', 'decimal'])}>`,
        ),
        Match.when(
          12,
          () => `STRLEN(STR(${callback()})) ${result.pick(['>', '=', '<'])} ${result.int(4)}`,
        ),
        Match.when(
          13,
          () =>
            `${callback()} ${result.pick(['IN', 'NOT IN'])} (${this.constant()}, ${this.operand()})`,
        ),
        Match.when(14, () => callback()),
        Match.when(15, () => `STR(${callback()}) = ${result.pick(['"a"', '"1"', `"${EX}r1"`])}`),
        Match.when(16, () => {
          // Not translatable: evaluated by the engine.
          return `REGEX(STR(${callback()}), "^a")`;
        }),
        Match.when(17, () => `${callback()} + 1 > 2`),
        Match.when(18, () => `!(${this.expr(depth - 1)})`),
        Match.when(
          Match.is(19, 20),
          () => `(${this.expr(depth - 1)}) && (${this.expr(depth - 1)})`,
        ),
      )
      .pipe(
        Match.when(21, () => `(${this.expr(depth - 1)}) || (${this.expr(depth - 1)})`),
        Match.when(
          22,
          () => `${result.chance(0.5) ? 'EXISTS' : 'NOT EXISTS'} { ${this.triple()} }`,
        ),
        Match.orElse(
          () =>
            `IF(${this.expr(depth - 1)}, ${this.operand()}, ${this.operand()}) = ${this.operand()}`,
        ),
      );
  }

  path(): string {
    const result = this.r;
    const property = () => result.pick(predicates).toString();
    const step = Match.value(result.int(6)).pipe(
      Match.when(Match.is(0, 1), property),
      Match.when(2, () => `(${property()}/${property()})`),
      Match.when(3, () => `(${property()}|^${property()})`),
      Match.when(4, () => `!(${property()}|^${property()})`),
      Match.orElse(() => `^${property()}`),
    );
    return `(${step})${result.pick(['+', '*', '?'])}`;
  }

  triple(): string {
    const result = this.r;
    const firstPickText = result.chance(0.75)
      ? result.pick(VARS)
      : result.chance(0.9)
        ? result.pick(resources).toString()
        : `<<( ${tripleTerm.subject.toString()} ${tripleTerm.predicate.toString()} ?d )>>`;
    const secondPickText = result.chance(0.1)
      ? this.path()
      : result.chance(0.7)
        ? result.pick(predicates).toString()
        : result.pick(VARS);
    const thirdPickText = result.chance(0.7) ? result.pick(VARS) : this.constant();
    return `${firstPickText} ${secondPickText} ${thirdPickText} .`;
  }

  group(depth: number): string {
    const result = this.r;
    const parts: Array<string> = [this.triple()];
    const count = result.int(depth > 0 ? 4 : 2);
    globalThis.Array.from({ length: count }, () => {
      const choice = result.int(depth > 0 ? 12 : 3);
      Match.value(choice).pipe(
        Match.when(Match.is(0, 1), () => {
          parts.push(this.triple());
        }),
        Match.when(2, () => {
          parts.push(`FILTER(${this.expr(2)})`);
        }),
        Match.when(3, () => {
          parts.push(
            `OPTIONAL { ${this.group(depth - 1)}${result.chance(0.4) ? ` FILTER(${this.expr(1)})` : ''} }`,
          );
        }),
        Match.when(4, () => {
          parts.push(`{ ${this.group(depth - 1)} } UNION { ${this.group(depth - 1)} }`);
        }),
        Match.when(5, () => {
          parts.push(`MINUS { ${this.group(depth - 1)} }`);
        }),
        Match.when(6, () => {
          const operandText = result.chance(0.5)
            ? this.operand()
            : result.chance(0.5)
              ? this.expr(1)
              : `COALESCE(${result.pick(VARS)}, ${this.operand()})`;
          parts.push(`BIND(${operandText} AS ?x${this.fresh++})`);
        }),
        Match.when(7, () => {
          parts.push(
            `VALUES ${result.pick(VARS)} { ${globalThis.Array.from({ length: 1 + result.int(3) }, () => (result.chance(0.2) ? 'UNDEF' : this.constant())).join(' ')} }`,
          );
        }),
        Match.when(8, () => {
          parts.push(
            `GRAPH ${result.chance(0.5) ? '?g' : result.pick(graphs).toString()} { ${this.group(depth - 1)} }`,
          );
        }),
        Match.when(9, () => {
          parts.push(
            `{ SELECT DISTINCT ${result.pick(VARS)} ${result.pick(VARS)} WHERE { ${this.group(depth - 1)} } }`,
          );
        }),
        Match.when(10, () => {
          const pickText = result.pick(VARS);
          parts.push(
            `{ SELECT ${pickText} (COUNT(${result.chance(0.5) ? '*' : `DISTINCT ${result.pick(VARS)}`}) AS ?n${this.fresh++}) WHERE { ${this.group(depth - 1)} } GROUP BY ${pickText} }`,
          );
        }),
        Match.orElse(() => {
          parts.push(`FILTER(${this.expr(2)})`);
        }),
      );
    });
    return parts.join(' ');
  }

  query(): string {
    const result = this.r;
    const where = this.group(2);
    return Match.value(result.int(5)).pipe(
      Match.when(0, () => `ASK { ${where} }`),
      Match.when(
        1,
        () => `SELECT DISTINCT ${result.pick(VARS)} ${result.pick(VARS)} WHERE { ${where} }`,
      ),
      Match.when(2, () => `SELECT (COUNT(*) AS ?count) WHERE { ${where} }`),
      Match.orElse(() => `SELECT * WHERE { ${where} }`),
    );
  }
}

// -----------------------------------------------------------------------------
// Comparison
// -----------------------------------------------------------------------------

const evaluate = (engine: Engine.SparqlEngineShape, query: string) =>
  Effect.gen(function* () {
    const answer = yield* engine.query(query);
    return yield* Match.value(answer).pipe(
      Match.tag('Ask', (result) => Effect.sync(() => [String(result.value)])),
      Match.tag('Select', (result) =>
        Effect.gen(function* () {
          return Array.sort(
            (yield* Stream.runCollect(result.bindings)).map((bindings) => bindings.key),
            Order.String,
          );
        }),
      ),
      Match.tag('Graph', (result) =>
        Effect.gen(function* () {
          return Array.sort(
            (yield* Stream.runCollect(result.quads)).map((quad) => quad.key),
            Order.String,
          );
        }),
      ),
      Match.exhaustive,
    );
  });

const DATASETS = Number(process.env.DIFF_DATASETS ?? 12);
const QUERIES_PER_DATASET = Number(process.env.DIFF_QUERIES ?? 40);
const SEED = Number(process.env.DIFF_SEED ?? 1000);

describe('Differential: SQL store vs in-memory store', () => {
  it.effect(
    `gives the same results for ${DATASETS * QUERIES_PER_DATASET} random queries`,
    () =>
      Effect.gen(function* () {
        let compared = 0;
        let rootInSql = 0;
        let sqlUsed = 0;
        let nonEmpty = 0;
        yield* Effect.forEach(
          globalThis.Array.from({ length: DATASETS }, (_, index) => index),
          Effect.fnUntraced(function* (delta) {
            const prngResult = prng(SEED + delta);
            const risky = delta % 3 === 2;
            const quads = makeData(prngResult, risky);
            const memory = yield* Store.makeMemory(Dataset.fromIterable(quads));
            let events: Array<SqlStore.QueryEvent> = [];
            yield* Effect.gen(function* () {
              const store = yield* SqlStore.SqlStore;
              yield* store.insert(quads);
              const sqlEngine = Engine.make(store);
              const memEngine = Engine.make(memory);
              const gen = new QueryGen(prngResult, risky);
              yield* Effect.forEach(
                globalThis.Array.from({ length: QUERIES_PER_DATASET }, (_, index) => index),
                Effect.fnUntraced(function* () {
                  const query = gen.query();
                  events = [];
                  const expected = yield* Effect.exit(evaluate(memEngine, query));
                  const actual = yield* Effect.exit(evaluate(sqlEngine, query));
                  // Both fail, or both succeed with the same rows.
                  assert(
                    Exit.isSuccess(actual) || Exit.isFailure(expected),
                    Exit.isFailure(actual)
                      ? `SQL evaluation failed for ${query}: ${String(actual.cause)}`
                      : '',
                  );
                  const outcome = (exit: typeof expected) =>
                    Exit.isFailure(exit) ? { query, failed: true } : { query, rows: exit.value };
                  expect(outcome(actual)).toEqual(outcome(expected));
                  if (Exit.isFailure(expected)) return;
                  compared++;
                  if (
                    Array.isReadonlyArrayNonEmpty(expected.value) &&
                    expected.value[0] !== 'false'
                  )
                    nonEmpty++;
                  if (Predicate.isTagged(events[0], 'Executed')) rootInSql++;
                  if (events.some(Predicate.isTagged('Executed'))) sqlUsed++;
                }),
                { concurrency: 1, discard: true },
              );
            }).pipe(
              withLayer(
                layerSqlite({
                  filename: ':memory:',
                  onQuery: (queryEvent) => events.push(queryEvent),
                }),
              ),
            );
          }),
          { concurrency: 1, discard: true },
        );
        yield* Effect.logInfo(
          `Compared ${compared} queries (${nonEmpty} with solutions): ${sqlUsed} used SQL, ${rootInSql} entirely in SQL`,
        );
        // Most generated queries are valid and use SQL.
        expect(compared).toBeGreaterThan(DATASETS * QUERIES_PER_DATASET * 0.8);
        expect(sqlUsed).toBeGreaterThan(compared * 0.8);
        expect(rootInSql).toBeGreaterThan(compared * 0.2);
        expect(nonEmpty).toBeGreaterThan(compared * 0.3);
      }),
    120_000,
  );
});

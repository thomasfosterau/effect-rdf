import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assert, describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as String from 'effect/String';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as Match from 'effect/Match';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Stream from 'effect/Stream';
import { Dataset, Isomorphism, Rdfs, Term } from '@thomasfosterau/effect-rdf';
import { Loader } from '@thomasfosterau/effect-rdf/rif';
import * as Ast from '../../src/sparql/Ast.ts';
import type { Bindings } from '../../src/sparql/Bindings.ts';
import * as Engine from '../../src/sparql/Engine.ts';
import * as OwlStore from '../../src/sparql/owl/OwlStore.ts';
import * as Parser from '../../src/sparql/Parser.ts';
import * as Results from '../../src/sparql/Results.ts';
import * as RifStore from '../../src/sparql/rif/RifStore.ts';
import * as Store from '../../src/sparql/Store.ts';
import { loader } from '../rif/support/suite.ts';
import { fromRdf, normalize, sameResults } from './support/compare.ts';
import {
  expectedResultFile,
  queryFile,
  readManifest,
  suitesDir,
  type TestCase,
} from './support/manifest.ts';
import { parseFile } from './support/rdf.ts';

const sparqlDir = path.join(suitesDir, 'rdf-tests', 'sparql');
const exists = fs.existsSync(sparqlDir);

/** Tests that are deliberately not run, with the reason. */
export const skipped: Readonly<Record<string, string>> = {};

const SKIPPED_DIRECTORIES = {
  'sparql11/service': 'SERVICE federation requires remote endpoints',
  'sparql11/protocol': 'Protocol tests belong to the HTTP server package',
  'sparql11/graph-store-protocol': 'Graph Store Protocol tests belong to the HTTP server package',
  'sparql11/http-rdf-update': 'Graph Store Protocol tests belong to the HTTP server package',
  'sparql11/service-description': 'Service descriptions belong to the HTTP server package',
} satisfies Readonly<Record<string, string>>;

/** How the engine can be made to answer under an entailment regime. */
type Regime = 'Simple' | 'RDFS' | 'OWL' | 'RIF';

/** The regimes that can be tried of those the test holds under. */
const regimesOf = ({ entailmentRegimes }: TestCase): ReadonlyArray<Regime> => {
  if (Array.isReadonlyArrayEmpty(entailmentRegimes)) return ['Simple'];
  return [
    ...(entailmentRegimes.some((regime) => ['RDF', 'RDFS', 'D'].includes(regime))
      ? (['RDFS'] as const)
      : []),
    ...(entailmentRegimes.includes('OWL-Direct') ? (['OWL'] as const) : []),
    ...(entailmentRegimes.includes('RIF') ? (['RIF'] as const) : []),
  ];
};

const EVAL_TYPES = MutableHashSet.make(
  'QueryEvaluationTest',
  'UpdateEvaluationTest',
  'CSVResultFormatTest',
);

const manifests = ['sparql10/manifest.ttl', 'sparql11/manifest-all.ttl', 'sparql12/manifest.ttl'];

const loadTests = (): Array<TestCase> => {
  if (!exists) return [];
  const seen = MutableHashSet.empty<string>();
  return manifests
    .flatMap((manifest) => readManifest(path.join(sparqlDir, manifest)))
    .filter((testCase) => {
      if (!MutableHashSet.has(EVAL_TYPES, testCase.type) || MutableHashSet.has(seen, testCase.id))
        return false;
      MutableHashSet.add(seen, testCase.id);
      return true;
    });
};

const skipReason = (testCase: TestCase): Option.Option<string> => {
  const rel = path.relative(sparqlDir, testCase.manifest);
  return Option.orElse(
    Option.map(
      Array.findFirst(Record.toEntries(SKIPPED_DIRECTORIES), ([dir]) => rel.startsWith(`${dir}/`)),
      ([, reason]) => reason,
    ),
    () =>
      Array.isReadonlyArrayEmpty(regimesOf(testCase))
        ? Option.some(`Entailment under ${testCase.entailmentRegimes.join(', ')} is not supported`)
        : Record.get(skipped, testCase.id),
  );
};

const loadDataset = (testCase: TestCase): Dataset.Dataset => {
  return Dataset.fromIterable([
    ...testCase.data.flatMap((file) => parseFile(file)),
    ...testCase.graphData.flatMap((graphDatum) =>
      parseFile(
        graphDatum.file,
        Term.namedNode(
          graphDatum.name !== '' ? graphDatum.name : pathToFileURL(graphDatum.file).href,
        ),
      ),
    ),
  ]);
};

/** Loads the graphs named in FROM / FROM NAMED clauses from files. */
const datasetClauseQuads = (query: Ast.Query, loaded: Dataset.Dataset): Array<Term.Quad> =>
  [...(query.dataset?.default ?? []), ...(query.dataset?.named ?? [])]
    .filter(
      (namedNode) =>
        namedNode.value.startsWith('file:') &&
        Array.isReadonlyArrayEmpty(Dataset.match(loaded, { graph: namedNode })) &&
        fs.existsSync(fileURLToPath(namedNode.value)),
    )
    .flatMap((namedNode) => parseFile(fileURLToPath(namedNode.value), namedNode));

const readExpected = (file: string): Results.ParsedResult | Dataset.Dataset => {
  const ext = file.slice(file.lastIndexOf('.') + 1);
  const text = fs.readFileSync(file, 'utf8');
  const codec = { srx: Results.Xml, srj: Results.Json, tsv: Results.Tsv, csv: Results.Csv }[ext];
  if (codec !== undefined) return Effect.runSync(codec.parse(text));
  const quads = parseFile(file);
  return Option.getOrElse(fromRdf(quads), () => Dataset.fromIterable(quads));
};

/** The `ORDER BY` variables, when every order key is a variable. */
const orderVariables = (query: Ast.Query): ReadonlyArray<string> =>
  query.orderBy.every((orderCondition) => Term.isVariable(orderCondition.expression))
    ? query.orderBy.flatMap((orderCondition) =>
        Term.isVariable(orderCondition.expression) ? [orderCondition.expression.value] : [],
      )
    : [];

const orderKey = (bindings: Bindings, vars: ReadonlyArray<string>): string =>
  vars
    .map((value) => {
      const groundTerm = bindings.map.get(value);
      return groundTerm === undefined
        ? ''
        : Term.isBlankNode(groundTerm)
          ? '_'
          : normalize(groundTerm).key;
    })
    .join('|');

/** Fails with an N-Quads diff unless the graphs are isomorphic. */
const expectIsomorphic = (actual: Dataset.Dataset, expected: Dataset.Dataset): void => {
  const want = Dataset.toNQuads(expected);
  expect(Isomorphism.isomorphic(actual, expected) ? want : Dataset.toNQuads(actual)).toBe(want);
};

const rowStrings = (rows: ReadonlyArray<Bindings>): ReadonlyArray<string> =>
  Array.sort(
    rows.map((row) => row.toString()),
    Order.String,
  );

/**
 * Fails unless the solutions match (as multisets, or as sets when `lax`), and
 * in `ORDER BY` order when the query has one and the test is not lax.
 */
const expectSameSolutions = (
  actual: ReadonlyArray<Bindings>,
  exp: ReadonlyArray<Bindings>,
  vars: ReadonlyArray<string>,
  lax: boolean,
): void => {
  const ok = sameResults(actual, exp, { lax });
  // On a mismatch, show the rows; equal rows differ only in blank nodes.
  expect(ok ? [] : rowStrings(actual)).toEqual(ok ? [] : rowStrings(exp));
  assert.isTrue(ok, 'Results differ only in blank node structure');
  if (Array.isReadonlyArrayEmpty(vars) || lax) return;
  expect(actual.map((bindings) => orderKey(bindings, vars))).toEqual(
    exp.map((bindings) => orderKey(bindings, vars)),
  );
};

/** The one rule document the tests name that their suite doesn't have; Sesame kept a copy. */
const rules = loader(
  HashMap.fromIterable([
    [
      'rif01.rif',
      path.join(
        suitesDir,
        'sesame/testsuites/sparql/src/main/resources/testcases-sparql-1.1-w3c/entailment/rif01.rif',
      ),
    ],
  ]),
);

const storeFor = (regime: Regime, memory: Store.QuadStoreShape) => {
  if (regime === 'OWL') return OwlStore.make(memory);
  return regime === 'RIF'
    ? // One test imports an OWL ontology that says nothing RDFS doesn't.
      RifStore.make(memory, { owlProfiles: 'rdfs' }).pipe(
        Effect.provideService(Loader.Loader, rules),
      )
    : Effect.succeed(memory);
};

const runQueryTest = (testCase: TestCase, regime: Regime, optimize: boolean) =>
  Effect.gen(function* () {
    const text = fs.readFileSync(queryFile(testCase), 'utf8');
    const baseIri = pathToFileURL(queryFile(testCase)).href;
    const query = yield* Parser.parseQuery(text, { baseIri });
    const asserted = loadDataset(testCase);
    // RDFS entailment is had by querying the graph's closure.
    const loaded = regime === 'RDFS' ? Rdfs.closure(asserted, { full: true }) : asserted;
    const initial = Dataset.addAll(loaded, datasetClauseQuads(query, loaded));
    const memory = yield* Store.makeMemory(initial);
    const store = yield* storeFor(regime, memory);
    const engine = Engine.make(store, { baseIri, optimize });
    const result = yield* engine.query(query);
    const expected = readExpected(expectedResultFile(testCase));
    yield* Match.value(result).pipe(
      Match.tag('Ask', (ask) =>
        Effect.sync(() => {
          expect(Dataset.isDataset(expected) ? undefined : expected).toEqual({
            _tag: 'Boolean',
            value: ask.value,
          });
        }),
      ),
      Match.tag('Graph', (graph) =>
        Effect.map(Stream.runCollect(graph.quads), (quads) => {
          const actual = Dataset.fromIterable(quads);
          // A CONSTRUCT or DESCRIBE test's expected result is loaded as a dataset.
          assert(Dataset.isDataset(expected), 'expected a graph result');
          expectIsomorphic(actual, expected);
        }),
      ),
      Match.tag('Select', (select) =>
        Effect.gen(function* () {
          const set = yield* Results.collect(select);
          let actual = set.bindings;
          // A SELECT test's expected result is loaded as a result set.
          assert(Predicate.isTagged(expected, 'ResultSet'), 'expected a result set');
          let exp = expected.bindings;
          if (
            testCase.type === 'CSVResultFormatTest' ||
            expectedResultFile(testCase).endsWith('.csv')
          ) {
            // Round-trip our results through CSV, as CSV is lossy.
            const csv = Results.Csv.serializeString(set);
            const back = yield* Results.Csv.parse(csv);
            assert(Predicate.isTagged(back, 'ResultSet'), 'CSV results parse to a result set');
            actual = back.bindings;
          }
          if (
            expectedResultFile(testCase).endsWith('.tsv') ||
            expectedResultFile(testCase).endsWith('.csv')
          ) {
            exp = exp.map((bindings) => bindings);
          }
          expectSameSolutions(actual, exp, orderVariables(query), testCase.laxCardinality);
        }),
      ),
      Match.exhaustive,
    );
  });

const updateEngine = (testCase: TestCase) =>
  Effect.gen(function* () {
    const baseIri = pathToFileURL(queryFile(testCase)).href;
    const store = yield* Store.makeMemory(loadDataset(testCase));

    return { store, engine: Engine.make(store, { baseIri }) };
  });

const runFailingUpdateTest = (testCase: TestCase) =>
  Effect.gen(function* () {
    const { engine } = yield* updateEngine(testCase);
    const outcome = yield* Effect.result(
      engine.update(fs.readFileSync(queryFile(testCase), 'utf8')),
    );
    expect(outcome._tag).toBe('Failure');
  });

const runUpdateTest = (testCase: TestCase) =>
  Effect.gen(function* () {
    const { store, engine } = yield* updateEngine(testCase);
    yield* engine.update(fs.readFileSync(queryFile(testCase), 'utf8'));
    const expected = Dataset.fromIterable([
      ...testCase.resultData.flatMap((file) => parseFile(file)),
      ...testCase.resultGraphData.flatMap((resultGraphDatum) =>
        parseFile(resultGraphDatum.file, Term.namedNode(resultGraphDatum.name)),
      ),
    ]);
    expectIsomorphic(yield* store.snapshot, expected);
  });

const tests = loadTests();

const label = (testCase: TestCase) =>
  `${path.relative(sparqlDir, path.dirname(testCase.manifest))}: ${testCase.name}`;

describe.skipIf(!exists)('SPARQL evaluation conformance', () => {
  const runnable = tests.filter((test) => Option.isNone(skipReason(test)));
  it('documents every skipped test', () => {
    const skippedTests = tests.filter((test) => Option.isSome(skipReason(test)));
    // Skipped: SERVICE federation, entailment regimes and protocol tests.
    expect(
      skippedTests.every((skippedTest) =>
        Option.exists(skipReason(skippedTest), String.isNonEmpty),
      ),
    ).toBe(true);
  });
  it.live.each(
    runnable
      .filter((testCase) => testCase.type !== 'UpdateEvaluationTest')
      .flatMap((testCase) =>
        regimesOf(testCase).map(
          (regime) =>
            [
              regime === 'Simple' ? label(testCase) : `${label(testCase)} (${regime})`,
              testCase,
              regime,
            ] as const,
        ),
      ),
  )(
    '%s',
    ([, testCase, regime]) =>
      Effect.gen(function* () {
        yield* runQueryTest(testCase, regime, true);
        // The optimizer must not change results.
        yield* runQueryTest(testCase, regime, false);
      }),
    20_000,
  );
  it.live.each(
    runnable
      .filter((testCase) => testCase.type === 'UpdateEvaluationTest')
      .map((testCase) => [label(testCase), testCase] as const),
  )(
    '%s',
    ([, testCase]) =>
      testCase.updateSuccess ? runUpdateTest(testCase) : runFailingUpdateTest(testCase),
    20_000,
  );
});

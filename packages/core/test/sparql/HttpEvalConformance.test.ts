/**
 * The W3C SPARQL query and update evaluation tests, run over the protocol:
 * each test's data is loaded into an in-process server, the query or update
 * is sent with the client, and the results are parsed by the client (in
 * JSON, XML and TSV) and compared with the expected results. This exercises
 * the whole server ↔ client round trip on the full variety of terms and
 * result shapes of the suites.
 *
 * The test manifests are read with the test support of the sparql package.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assert, describe, expect, it } from '@effect/vitest';
import * as Match from 'effect/Match';
import * as Array from 'effect/Array';
import * as HashSet from 'effect/HashSet';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as String from 'effect/String';
import * as Order from 'effect/Order';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { Dataset, Isomorphism, Term } from '@thomasfosterau/effect-rdf';
import {
  type Ast,
  type Bindings,
  Parser,
  Results,
  SparqlServer,
  Store,
  Testing,
} from '../../src/sparql/index.ts';
import * as SparqlClient from '../../src/sparql/SparqlClient.ts';
import { fromRdf, normalize, sameResults } from './support/compare.ts';
import { expectedResultFile, queryFile, readManifest, type TestCase } from './support/manifest.ts';
import { withLayer } from './support/layer.ts';
import { parseFile } from './support/rdf.ts';

const suitesDir =
  process.env.RDF_TEST_SUITES ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../.test-suites');
const sparqlDir = path.join(suitesDir, 'rdf-tests', 'sparql');
const exists = fs.existsSync(sparqlDir);

/** Directories whose tests are not run here, with the reason. */
const SKIPPED_DIRECTORIES = {
  'sparql11/service': 'Run by Federation.test.ts with one server per endpoint',
  'sparql11/entailment': 'Entailment regimes are not supported by the engine',
};

/**
 * Individual tests that cannot pass over the protocol, with the reason.
 */
const SKIPPED: Readonly<Record<string, string>> = {};

const EVAL_TYPES = HashSet.make(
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
      if (!HashSet.has(EVAL_TYPES, testCase.type) || MutableHashSet.has(seen, testCase.id))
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
    () => Record.get(SKIPPED, testCase.id),
  );
};

const loadDataset = (testCase: TestCase, query?: Ast.Query): Dataset.Dataset => {
  const quads = [
    ...testCase.data.flatMap((file) => parseFile(file)),
    ...testCase.graphData.flatMap((graphDatum) =>
      parseFile(
        graphDatum.file,
        Term.namedNode(
          graphDatum.name !== '' ? graphDatum.name : pathToFileURL(graphDatum.file).href,
        ),
      ),
    ),
  ];
  const loaded = Dataset.fromIterable(quads);
  // Graphs named in FROM / FROM NAMED are loaded from files.
  const graphs = [...(query?.dataset?.default ?? []), ...(query?.dataset?.named ?? [])];
  const fromFiles = graphs.flatMap((graph) => {
    if (
      !graph.value.startsWith('file:') ||
      Array.isReadonlyArrayNonEmpty(Dataset.match(loaded, { graph }))
    )
      return [];
    const file = fileURLToPath(graph.value);
    return fs.existsSync(file) ? parseFile(file, graph) : [];
  });
  return Dataset.fromIterable([...quads, ...fromFiles]);
};

const readExpected = (file: string): Results.ParsedResult | Dataset.Dataset => {
  const ext = file.slice(file.lastIndexOf('.') + 1);
  const text = fs.readFileSync(file, 'utf8');
  const codec = { srx: Results.Xml, srj: Results.Json, tsv: Results.Tsv, csv: Results.Csv }[ext];
  if (codec !== undefined) return Effect.runSync(codec.parse(text));
  const quads = parseFile(file);
  return Option.getOrElse(fromRdf(quads), () => Dataset.fromIterable(quads));
};

const orderKey = (
  other: { readonly map: ReadonlyMap<string, Term.GroundTerm> },
  vars: ReadonlyArray<string>,
) =>
  vars
    .map((value) => {
      const groundTerm = other.map.get(value);
      return groundTerm === undefined
        ? ''
        : Term.isBlankNode(groundTerm)
          ? '_'
          : normalize(groundTerm).key;
    })
    .join('|');

const sortedStrings = (bindings: ReadonlyArray<{ readonly toString: () => string }>) =>
  Array.sort(
    bindings.map((binding) => binding.toString()),
    Order.String,
  );

const ENDPOINT = 'http://sparql.test/sparql';

const clientLayer = (data: Dataset.Dataset, baseIri: string, resultsAccept: string) =>
  SparqlClient.layer({ endpoint: ENDPOINT, resultsAccept, method: 'post' }).pipe(
    Layer.provide(Testing.layerClient({ baseIri })),
    Layer.provideMerge(SparqlServer.layerMemoryServices(data, { baseIri })),
  );

const FORMATS = [
  'application/sparql-results+json',
  'application/sparql-results+xml',
  'text/tab-separated-values',
] as const;

/** Fails with an N-Quads diff unless the graphs are isomorphic. */
const expectIsomorphic = (actual: Dataset.Dataset, exp: Dataset.Dataset): void => {
  const isomorphic = Isomorphism.isomorphic(actual, exp);
  expect(isomorphic ? '' : Dataset.toNQuads(actual)).toBe(isomorphic ? '' : Dataset.toNQuads(exp));
};

/** The `ORDER BY` variables of a query, when every key is a plain variable. */
const orderVariables = (query: Ast.Query): ReadonlyArray<string> => {
  const vars = Array.filterMap(query.orderBy, (orderCondition) =>
    Term.isVariable(orderCondition.expression)
      ? Result.succeed(orderCondition.expression.value)
      : Result.failVoid,
  );
  return vars.length === query.orderBy.length ? vars : [];
};

/**
 * Fails unless the solutions match (as multisets, or as sets when `lax`), and
 * in `ORDER BY` order when the query has one and the test is not lax.
 */
const expectSameSolutions = (
  actual: ReadonlyArray<Bindings.Bindings>,
  exp: ReadonlyArray<Bindings.Bindings>,
  vars: ReadonlyArray<string>,
  lax: boolean,
): void => {
  const same = sameResults(actual, exp, { lax });
  expect(same ? [] : sortedStrings(actual)).toEqual(same ? [] : sortedStrings(exp));
  expect(same, 'Results differ only in blank node structure').toBe(true);
  if (Array.isReadonlyArrayEmpty(vars) || lax) return;
  expect(actual.map((bindings) => orderKey(bindings, vars))).toEqual(
    exp.map((bindings) => orderKey(bindings, vars)),
  );
};

const runQueryTest = (testCase: TestCase, accept: string) =>
  Effect.gen(function* () {
    const text = fs.readFileSync(queryFile(testCase), 'utf8');
    const baseIri = pathToFileURL(queryFile(testCase)).href;
    const parsed = yield* Parser.parseQuery(text, { baseIri });
    const expected = readExpected(expectedResultFile(testCase));
    yield* Effect.gen(function* () {
      const client = yield* SparqlClient.SparqlClient;
      return yield* Match.value(parsed).pipe(
        Match.tag('Ask', () =>
          Effect.gen(function* () {
            const value = yield* client.ask(text);

            expect(expected).toEqual({ _tag: 'Boolean', value });
            return;
          }),
        ),
        Match.tag('Construct', 'Describe', () =>
          Effect.gen(function* () {
            const actual = yield* client.constructDataset(text);

            // A CONSTRUCT or DESCRIBE test's expected result was loaded as a dataset.
            assert(Dataset.isDataset(expected), 'Expected a dataset');
            expectIsomorphic(actual, expected);
            return;
          }),
        ),
        Match.tag('Select', (query) =>
          Effect.gen(function* () {
            const set = yield* client.selectAll(text);
            let actual = set.bindings;
            if (
              testCase.type === 'CSVResultFormatTest' ||
              expectedResultFile(testCase).endsWith('.csv')
            ) {
              const csv = Results.Csv.serializeString(set);
              // The CSV serialization of a result set parses back to a result set.
              const reparsed = yield* Results.Csv.parse(csv);
              assert(Predicate.isTagged(reparsed, 'ResultSet'), 'Expected a result set');
              actual = reparsed.bindings;
            }

            // A SELECT test's expected result was loaded as a result set.
            assert(
              !Dataset.isDataset(expected) && Predicate.isTagged(expected, 'ResultSet'),
              'Expected a result set',
            );
            expectSameSolutions(
              actual,
              expected.bindings,
              orderVariables(query),
              testCase.laxCardinality,
            );
            return;
          }),
        ),
        Match.exhaustive,
      );
    }).pipe(withLayer(clientLayer(loadDataset(testCase, parsed), baseIri, accept)));
  });

const runUpdateTest = (testCase: TestCase) =>
  Effect.gen(function* () {
    const text = fs.readFileSync(queryFile(testCase), 'utf8');
    const baseIri = pathToFileURL(queryFile(testCase)).href;
    yield* Effect.gen(function* () {
      const client = yield* SparqlClient.SparqlClient;
      const outcome = yield* Effect.result(client.update(text));
      expect(testCase.updateSuccess ? 'Failure' : outcome._tag).toBe('Failure');
      if (!testCase.updateSuccess) return;
      yield* Effect.fromResult(outcome);
      const expected = Dataset.fromIterable([
        ...testCase.resultData.flatMap((file) => parseFile(file)),
        ...testCase.resultGraphData.flatMap((resultGraphDatum) =>
          parseFile(resultGraphDatum.file, Term.namedNode(resultGraphDatum.name)),
        ),
      ]);
      const actual = yield* Store.toDataset(yield* Store.QuadStore);
      const isomorphic = Isomorphism.isomorphic(actual, expected);
      expect(isomorphic ? '' : Dataset.toNQuads(actual)).toBe(
        isomorphic ? '' : Dataset.toNQuads(expected),
      );
    }).pipe(withLayer(clientLayer(loadDataset(testCase), baseIri, FORMATS[0])));
  });

const tests = loadTests();
const label = (testCase: TestCase) =>
  `${path.relative(sparqlDir, path.dirname(testCase.manifest))}: ${testCase.name}`;

describe.skipIf(!exists)('SPARQL evaluation conformance over HTTP (client ↔ server)', () => {
  const runnable = tests.filter((test) => Option.isNone(skipReason(test)));
  it('runs every evaluation test outside the skipped directories', () => {
    expect(
      tests
        .filter((test) => Option.isSome(skipReason(test)))
        .every((test) => String.isNonEmpty(Option.getOrElse(skipReason(test), () => ''))),
    ).toBe(true);
    expect(runnable.length).toBeGreaterThan(600);
  });
  it.live.each(
    runnable
      .filter((testCase) => testCase.type !== 'UpdateEvaluationTest')
      .map((testCase) => [label(testCase), testCase] as const),
  )(
    '%s',
    ([, testCase]) =>
      // One format at a time, as the loop this replaced did.
      Effect.forEach(FORMATS, (accept) => runQueryTest(testCase, accept), {
        concurrency: 1,
        discard: true,
      }),
    20_000,
  );
  it.live.each(
    runnable
      .filter((testCase) => testCase.type === 'UpdateEvaluationTest')
      .map((testCase) => [label(testCase), testCase] as const),
  )('%s', ([, testCase]) => runUpdateTest(testCase), 20_000);
});

import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from '@effect/vitest';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Result from 'effect/Result';
import type * as Ast from '../../src/sparql/Ast.ts';
import * as Generator from '../../src/sparql/Generator.ts';
import * as Parser from '../../src/sparql/Parser.ts';
import { queryFile, readManifest, suitesDir, type TestCase } from './support/manifest.ts';

const sparqlDir = path.join(suitesDir, 'rdf-tests', 'sparql');
const exists = fs.existsSync(sparqlDir);

const SYNTAX_TYPES = MutableHashSet.make(
  'PositiveSyntaxTest',
  'PositiveSyntaxTest11',
  'NegativeSyntaxTest',
  'NegativeSyntaxTest11',
  'PositiveUpdateSyntaxTest',
  'PositiveUpdateSyntaxTest11',
  'NegativeUpdateSyntaxTest',
  'NegativeUpdateSyntaxTest11',
);

const manifests = ['sparql10/manifest.ttl', 'sparql11/manifest-all.ttl', 'sparql12/manifest.ttl'];

const loadTests = (): Array<TestCase> => {
  if (!exists) return [];
  const seen = MutableHashSet.empty<string>();
  return manifests
    .flatMap((manifest) => readManifest(path.join(sparqlDir, manifest)))
    .filter((testCase) => {
      if (
        !MutableHashSet.has(SYNTAX_TYPES, testCase.type) ||
        MutableHashSet.has(seen, testCase.id) ||
        testCase.query === undefined
      ) {
        return false;
      }
      MutableHashSet.add(seen, testCase.id);
      return true;
    });
};

const tests = loadTests();
const positive = tests.filter((test) => test.type.startsWith('Positive'));
const negative = tests.filter((test) => test.type.startsWith('Negative'));

const parse = (
  text: string,
  file: string,
  update: boolean,
): Result.Result<Ast.Query | Ast.Update, Parser.SparqlParseError> => {
  const options = { baseIri: pathToFileURL(file).href };
  // SAFETY: an update parse result is assignable to the wider query-or-update result; the cast only
  // widens it.
  return update ? Parser.parseUpdateResult(text, options) : Parser.parseQueryResult(text, options);
};

const isUpdate = (testCase: TestCase): boolean =>
  testCase.type.includes('Update') || queryFile(testCase).endsWith('.ru');

/** Parses, prints, re-parses and re-prints; returns both printed texts. */
const roundTrip = (testCase: TestCase): readonly [string, string] => {
  const parsed = parse(
    fs.readFileSync(queryFile(testCase), 'utf8'),
    queryFile(testCase),
    isUpdate(testCase),
  );
  if (Result.isFailure(parsed)) return expect.fail(parsed.failure.message);
  const printed = Generator.print(parsed.success);
  const reparsed = parse(printed, queryFile(testCase), isUpdate(testCase));
  if (Result.isFailure(reparsed)) {
    return expect.fail(`Re-parse failed: ${reparsed.failure.message}\n${printed}`);
  }
  return [printed, Generator.print(reparsed.success)];
};

const cases = (list: ReadonlyArray<TestCase>) =>
  list.map((testCase) => [path.relative(sparqlDir, queryFile(testCase)), testCase] as const);

describe.skipIf(!exists)('SPARQL syntax conformance (positive)', () => {
  it.each(cases(positive))('%s', (_, testCase) => {
    const [printed, reprinted] = roundTrip(testCase);
    expect(reprinted).toBe(printed);
  });
});

describe.skipIf(!exists)('SPARQL syntax conformance (negative)', () => {
  it.each(cases(negative))('%s', (_, testCase) => {
    const result = parse(
      fs.readFileSync(queryFile(testCase), 'utf8'),
      queryFile(testCase),
      isUpdate(testCase),
    );
    expect(Result.isFailure(result)).toBe(true);
  });
});

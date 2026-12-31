/**
 * W3C SHACL test suite (data-shapes-test-suite). Runs every `sht:Validate`
 * entry of the core manifests and compares the produced report with the
 * expected one: the `sh:conforms` flag and the multiset of results matched on
 * focusNode / resultPath / value / sourceShape / sourceConstraintComponent /
 * severity (and expected `sh:resultMessage`s), ignoring blank node identity.
 *
 * SHACL-SPARQL tests (the `sparql/` folder) are skipped here: SPARQL
 * constraints require a `Sparql.SparqlConstraintEvaluator`, provided by
 * `@thomasfosterau/effect-rdf/sparql/shacl`, whose conformance test runs them.
 */
import { assert, describe, expect, it } from '@effect/vitest';
import { Dataset, Term, Vocab } from '@thomasfosterau/effect-rdf';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Path, ValidationReport, Validator } from '@thomasfosterau/effect-rdf/shacl';
import { parseTurtle } from './utils/turtle.ts';

const here = dirname(fileURLToPath(import.meta.url));
const suites = process.env['RDF_TEST_SUITES'] ?? resolve(here, '../../../../.test-suites');
const root = resolve(suites, 'data-shapes/data-shapes-test-suite/tests');
const exists = existsSync(resolve(root, 'manifest.ttl'));

const mf = (local: string) =>
  Term.namedNode(`http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#${local}`);
const sht = (local: string) => Term.namedNode(`http://www.w3.org/ns/shacl-test#${local}`);
const { rdf } = Vocab;

/** Tests deliberately not run, with the reason. */
const skipList: Record.ReadonlyRecord<string, string> = {
  // Every test under sparql/ is skipped (see below); nothing in core is skipped.
};

interface TestCase {
  readonly name: string;
  readonly manifest: string;
  readonly ds: Dataset.Dataset;
  readonly node: Term.Subject;
}

/** The IRI of a manifest node the suite names with an IRI. */
const iri = (term: Term.Term): Term.NamedNode =>
  Term.isNamedNode(term) ? term : assert.fail(`expected an IRI in the manifest, got ${term.key}`);

const loaded = MutableHashMap.empty<string, Dataset.Dataset>();
const load = (iriText: string): Dataset.Dataset => {
  const file = fileURLToPath(iriText.split('#')[0] ?? iriText);
  return Option.getOrElse(MutableHashMap.get(loaded, file), () => {
    const ds = parseTurtle(readFileSync(file, 'utf8'), pathToFileURL(file).href);
    MutableHashMap.set(loaded, file, ds);
    return ds;
  });
};

const collect = (manifestIri: string, out: Array<TestCase>): void => {
  const ds = load(manifestIri);
  const self = Term.namedNode(manifestIri);
  Array.forEach(Dataset.objectsOf(ds, self, mf('include')), (inc) => collect(iri(inc).value, out));
  Array.forEach(Dataset.objectsOf(ds, self, mf('entries')), (list) =>
    Array.forEach(
      Option.getOrElse(Dataset.list(ds, list), () => []),
      (entry) => {
        const node = iri(entry);
        const name = node.value.slice(pathToFileURL(root).href.length + 1);
        out.push({ name, manifest: manifestIri, ds, node });
      },
    ),
  );
};

const cases: Array<TestCase> = [];
if (exists) collect(pathToFileURL(resolve(root, 'manifest.ttl')).href, cases);

const blankKeys = (ds: Dataset.Dataset): ReadonlyArray<string> =>
  Array.flatMap(Array.fromIterable(ds), (quad) =>
    Array.map(
      Array.filter([quad.subject, quad.object], Term.isBlankNode),
      (blankNode) => blankNode.key,
    ),
  );

const optMatches = <A>(
  firstOption: Option.Option<A>,
  secondOption: Option.Option<A>,
  transform: (x: A, y: A) => boolean,
) =>
  Option.isNone(firstOption)
    ? Option.isNone(secondOption)
    : Option.isSome(secondOption) && transform(firstOption.value, secondOption.value);

const describeResults = (rs: ReadonlyArray<ValidationReport.ValidationResult>) =>
  ValidationReport.format({
    _tag: 'ValidationReport',
    conforms: Array.isReadonlyArrayEmpty(rs),
    results: rs,
  });

const runCase = (tc: TestCase) =>
  Effect.gen(function* () {
    const one = (term: Term.Term, namedNode: Term.NamedNode): Term.Object =>
      Option.getOrElse(
        Term.isSubject(term)
          ? Array.head(Dataset.objectsOf(tc.ds, term, namedNode))
          : Option.none(),
        () => assert.fail(`${term.key} has no ${namedNode.key}`),
      );
    const action = one(tc.node, mf('action'));
    const data = load(iri(one(action, sht('dataGraph'))).value);
    const shapes = load(iri(one(action, sht('shapesGraph'))).value);
    const expectedNode = one(tc.node, mf('result'));

    const exit = yield* Effect.exit(Validator.validate(data, shapes));
    const expectsFailure = expectedNode.key === sht('Failure').key;
    expect(expectsFailure ? Exit.isFailure(exit) : true).toBe(true);
    if (expectsFailure) return;
    if (Exit.isFailure(exit)) assert.fail(`validation failed: ${String(exit.cause)}`);
    const actual = exit.value;

    const expectedResult = ValidationReport.fromDataset(
      tc.ds,
      Term.isResource(expectedNode) ? expectedNode : assert.fail('mf:result is not a report node'),
    );
    if (Result.isFailure(expectedResult)) assert.fail(expectedResult.failure.message);
    const expected = expectedResult.success;

    // Actual reports must also round-trip through RDF.
    const roundTrip = ValidationReport.fromDataset(ValidationReport.toDataset(actual));
    expect(Result.isSuccess(roundTrip)).toBe(true);

    const known = MutableHashSet.fromIterable([...blankKeys(data), ...blankKeys(shapes)]);
    const termMatches = (firstTerm: Term.Term, secondTerm: Term.Term) =>
      Term.isBlankNode(firstTerm) &&
      Term.isBlankNode(secondTerm) &&
      !MutableHashSet.has(known, firstTerm.key)
        ? true
        : firstTerm.key === secondTerm.key;
    const resultMatches = (
      firstValidationResult: ValidationReport.ValidationResult,
      secondValidationResult: ValidationReport.ValidationResult,
    ) =>
      termMatches(firstValidationResult.focusNode, secondValidationResult.focusNode) &&
      termMatches(firstValidationResult.sourceShape, secondValidationResult.sourceShape) &&
      firstValidationResult.sourceConstraintComponent.key ===
        secondValidationResult.sourceConstraintComponent.key &&
      firstValidationResult.severity.key === secondValidationResult.severity.key &&
      optMatches(firstValidationResult.value, secondValidationResult.value, termMatches) &&
      optMatches(
        firstValidationResult.resultPath,
        secondValidationResult.resultPath,
        Path.equals,
      ) &&
      firstValidationResult.messages.every((message) =>
        secondValidationResult.messages.some((literal) => literal.key === message.key),
      );

    // Backtracking bipartite matching of expected to actual results.
    const used = MutableHashSet.empty<number>();
    const match = (index: number): boolean =>
      Option.match(Array.get(expected.results, index), {
        onNone: () => true,
        onSome: (validationResult) =>
          actual.results.some((result, innerIndex) => {
            if (MutableHashSet.has(used, innerIndex) || !resultMatches(validationResult, result))
              return false;
            MutableHashSet.add(used, innerIndex);
            if (match(index + 1)) return true;
            MutableHashSet.remove(used, innerIndex);
            return false;
          }),
      });
    const summary = (ok: boolean) =>
      ok
        ? 'match'
        : `expected (conforms=${expected.conforms}):\n${describeResults(expected.results)}\nactual (conforms=${actual.conforms}):\n${describeResults(actual.results)}`;
    expect(
      summary(
        actual.conforms === expected.conforms &&
          actual.results.length === expected.results.length &&
          match(0),
      ),
    ).toBe('match');
  });

const classify = (tc: TestCase): Option.Option<string> => {
  const type = Array.head(Dataset.objectsOf(tc.ds, tc.node, rdf.type));
  return tc.name.startsWith('sparql/')
    ? Option.some(
        'SHACL-SPARQL needs a SparqlConstraintEvaluator; run by @thomasfosterau/effect-rdf/sparql/shacl',
      )
    : !Option.exists(type, (target) => target.key === sht('Validate').key)
      ? Option.some(
          `unsupported test type ${Option.getOrUndefined(Option.map(type, (target) => target.key))}`,
        )
      : Record.get(skipList, tc.name);
};
const runnable = cases.filter((tc) => Option.isNone(classify(tc)));
const skipped = cases.flatMap((tc) =>
  Option.toArray(Option.map(classify(tc), (reason) => ({ tc, reason }))),
);

describe.skipIf(!exists)('SHACL test suite', () => {
  Array.forEach(runnable, (tc) => it.effect(tc.name, () => runCase(tc)));
  Array.forEach(skipped, ({ tc, reason }) => {
    it.skip(`${tc.name} (skipped: ${reason})`, () => {});
  });
});

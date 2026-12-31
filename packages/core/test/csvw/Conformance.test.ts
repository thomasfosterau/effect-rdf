/**
 * W3C CSV on the Web test suite (`w3c/csvw`, `tests/`;
 * `scripts/fetch-test-suites.sh`): the validation, CSV2RDF and CSV2JSON
 * manifests. Skipped when the suite is not present.
 *
 * The suite's CSV files are split into records by `test/support/csv.ts`, a
 * test-only stand-in for `@thomasfosterau/effect-csv`. Metadata at the
 * default locations (`{+url}-metadata.json`, `csv-metadata.json`) is found
 * through the `Loader`, as is the `Link` header a test declares
 * (`csvt:httpLink`) and the site-wide `/.well-known/csvm` file (the suite
 * ships none, so the harness stands it in).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vite-plus/test';
import { Dataset, Isomorphism, Term } from '@thomasfosterau/effect-rdf';
import { Manifest, Turtle } from '@thomasfosterau/effect-rdf/turtle';
import * as Array from 'effect/Array';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { Csv2Json, Csv2Rdf, Processor, Report } from '@thomasfosterau/effect-rdf/csvw';
import * as Csv from './support/csv.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const suites = process.env['RDF_TEST_SUITES'] ?? path.resolve(here, '../../../../.test-suites');
const root = path.join(suites, 'csvw', 'tests');
const exists = fs.existsSync(path.join(root, 'manifest-rdf.ttl'));
const BASE = 'http://www.w3.org/2013/csvw/tests/';

const csvt = (local: string) => Term.namedNode(`http://www.w3.org/2013/csvw/tests/vocab#${local}`);

/** Tests deliberately not run, with the reason (by test number). */
const skipList: ReadonlyArray<readonly [string, string]> = [];

/**
 * The site-wide `/.well-known/csvm` file of the suite's server, the same for
 * every test: the two default locations, then the two more that test259
 * (`csvm.json`) and test260 (`{+url}.json`) find their metadata at.
 */
const WELL_KNOWN = '{+url}-metadata.json\ncsv-metadata.json\n{+url}.json\ncsvm.json\n';

const fileOf = (url: string): string => path.join(root, url.slice(BASE.length));

const loaderFor = (current: Case) =>
  Processor.Loader.of({
    table: (url, dialect) =>
      Effect.suspend(() => {
        const file = fileOf(url.replace(/[?#].*$/, ''));
        if (!url.startsWith(BASE) || !fs.existsSync(file))
          return Effect.fail(new Processor.LoadError({ message: `no table at ${url}`, url }));
        return Effect.succeed(
          Csv.parse(Csv.decode(new Uint8Array(fs.readFileSync(file)), dialect.encoding), dialect),
        );
      }),
    document: (url) =>
      Effect.sync(() => {
        if (url === 'http://www.w3.org/.well-known/csvm') return Option.some(WELL_KNOWN);
        const file = fileOf(url.replace(/#.*$/, ''));
        return url.startsWith(BASE) && fs.existsSync(file) && fs.statSync(file).isFile()
          ? Option.some(fs.readFileSync(file, 'utf8'))
          : Option.none();
      }),
    linkHeader: (url) => Effect.succeed(url === current.action ? current.httpLink : Option.none()),
  });

interface Case {
  readonly id: string;
  readonly kind: string;
  readonly action: string;
  readonly result: Option.Option<string>;
  readonly metadata: Option.Option<string>;
  /** The `Link` header the test's HTTP response carries (`csvt:httpLink`). */
  readonly httpLink: Option.Option<string>;
  readonly minimal: boolean;
}

const load = (manifest: string): ReadonlyArray<Case> =>
  exists
    ? Effect.runSync(
        Effect.map(
          Manifest.load(
            `${BASE}${manifest}`,
            Manifest.fileReader(BASE, `${root}/`, (file) =>
              Effect.sync(() => fs.readFileSync(file, 'utf8')),
            ),
          ),
          (entries) =>
            Array.map(entries, (entry): Case => {
              const option = Dataset.objectOf(entry.dataset, entry.node, csvt('option'));
              const optionValue = (local: string) =>
                Option.flatMap(option, (options) =>
                  Term.isSubject(options)
                    ? Dataset.objectOf(entry.dataset, options, csvt(local))
                    : Option.none(),
                );
              return {
                id: entry.id.replace(/^.*#/, '').slice(0, 7),
                kind: entry.kind,
                action: Option.getOrElse(entry.action, () => ''),
                result: entry.result,
                metadata: Option.map(
                  Option.filter(optionValue('metadata'), Term.isNamedNode),
                  (namedNode) => namedNode.value,
                ),
                httpLink: Option.map(
                  Option.filter(
                    Dataset.objectOf(entry.dataset, entry.node, csvt('httpLink')),
                    Term.isLiteral,
                  ),
                  (literal) => literal.value,
                ),
                minimal: Option.exists(
                  optionValue('minimal'),
                  (target) => Term.isLiteral(target) && target.value === 'true',
                ),
              };
            }),
        ),
      )
    : [];

const run = (current: Case, validate: boolean) => {
  const loader = loaderFor(current);
  const program = current.action.endsWith('.json')
    ? Effect.flatMap(loader.document(current.action), (text) =>
        Processor.fromMetadata(
          current.action,
          Option.getOrElse(text, () => ''),
          { validate },
        ),
      )
    : Option.match(current.metadata, {
        onNone: () => Processor.fromTabular(current.action, { validate }),
        onSome: (url) =>
          Effect.flatMap(loader.document(url), (text) =>
            Processor.fromTabular(current.action, {
              validate,
              metadata: { url, text: Option.getOrElse(text, () => '') },
            }),
          ),
      });
  return Effect.runSyncExit(Effect.provideService(program, Processor.Loader, loader));
};

const readResult = (current: Case): string =>
  fs.readFileSync(fileOf(Option.getOrElse(current.result, () => '')), 'utf8');

const parseJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
const showJson = Schema.encodeSync(Schema.fromJsonString(Schema.Json));

const showIssues = (issues: ReadonlyArray<Report.Issue>): string =>
  Array.join(
    Array.map(issues, (issue) => `${issue.level}: ${issue.message}`),
    '; ',
  );

type Exited = ReturnType<typeof run>;

/**
 * Why a run does not have the outcome its test type expects (`''` when it
 * does): negative tests fail or report an error; the others succeed without
 * errors, with warnings exactly when the type says so, and then pass `check`.
 */
const verdict = (
  current: Case,
  exit: Exited,
  negative: string,
  withWarnings: boolean,
  check: (processed: Processor.Processed) => string,
): string =>
  Exit.match(exit, {
    onFailure: (cause) => (current.kind === negative ? '' : `failed: ${Cause.pretty(cause)}`),
    onSuccess: (processed) => {
      const report = processed.report;
      const errors = Report.errors(report);
      const warnings = Report.warnings(report);
      if (current.kind === negative)
        return Array.isReadonlyArrayNonEmpty(errors) ? '' : 'expected an error, none raised';
      if (Array.isReadonlyArrayNonEmpty(errors)) return `unexpected errors: ${showIssues(errors)}`;
      if (withWarnings && !Array.isReadonlyArrayNonEmpty(warnings))
        return 'expected a warning, none raised';
      if (!withWarnings && Array.isReadonlyArrayNonEmpty(warnings))
        return `unexpected warnings: ${showIssues(warnings)}`;
      return check(processed);
    },
  });

const cases = (manifest: string) =>
  Array.map(load(manifest), (current) => [`${current.id} ${current.kind}`, current] as const);

/** One test per manifest entry; entries in the skip list are reported as skipped with their reason. */
const suite = (
  manifest: string,
  validate: boolean,
  negative: string,
  check: (c: Case, processed: Processor.Processed) => string,
) =>
  Array.forEach(cases(manifest), ([name, current]) => {
    const reason = Option.map(
      Array.findFirst(skipList, ([id]) => id === current.id),
      ([, why]) => ` (skipped: ${why})`,
    );
    it.skipIf(Option.isSome(reason))(`${name}${Option.getOrElse(reason, () => '')}`, () => {
      const exit = run(current, validate);
      expect(
        verdict(current, exit, negative, current.kind.includes('Warning'), (processed) =>
          check(current, processed),
        ),
      ).toBe('');
    });
  });

describe.skipIf(!exists)('CSVW validation', () => {
  suite('manifest-validation.ttl', true, 'NegativeValidationTest', () => '');
});

describe.skipIf(!exists)('CSVW csv2rdf', () => {
  suite('manifest-rdf.ttl', false, 'NegativeRdfTest', (current, processed) => {
    const actual = Csv2Rdf.toDataset(processed.group, {
      mode: current.minimal ? 'minimal' : 'standard',
    });
    const expected = Effect.runSync(
      Turtle.parse(readResult(current), { baseIri: Option.getOrElse(current.result, () => BASE) }),
    ).dataset;
    return Isomorphism.isomorphic(actual, expected)
      ? ''
      : `not isomorphic\nactual:\n${Dataset.toNQuads(actual)}\nexpected:\n${Dataset.toNQuads(expected)}`;
  });
});

describe.skipIf(!exists)('CSVW csv2json', () => {
  suite('manifest-json.ttl', false, 'NegativeJsonTest', (current, processed) => {
    const actual = Csv2Json.toJson(processed.group, {
      mode: current.minimal ? 'minimal' : 'standard',
    });
    const expected = parseJson(readResult(current));
    return isDeepStrictEqual(actual, expected)
      ? ''
      : `JSON differs\nactual:\n${showJson(actual)}\nexpected:\n${showJson(expected)}`;
  });
});

/**
 * The RDFa test suite (`rdfa/rdfa.github.io`, `test-suite/`;
 * `scripts/fetch-test-suites.sh`): RDFa 1.1 and RDFa Lite 1.1 in the HTML5
 * host language. Each test is an ASK query over the parsed document, whose
 * answer the manifest gives. Skipped when the suite is not present.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Schema from 'effect/Schema';
import { Rdfa } from '@thomasfosterau/effect-rdf/rdfa';
import * as Engine from '../../src/sparql/Engine.ts';
import * as Store from '../../src/sparql/Store.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const suites = process.env['RDF_TEST_SUITES'] ?? path.resolve(here, '../../../../.test-suites');
const root = path.join(suites, 'rdfa', 'test-suite');
const exists = fs.existsSync(path.join(root, 'manifest.jsonld'));
const BASE = 'http://rdfa.info/test-suite/test-cases/';

const TestCase = Schema.Struct({
  num: Schema.String,
  description: Schema.String,
  isExpected: Schema.Boolean,
  hostLanguages: Schema.Array(Schema.String),
  versions: Schema.Array(Schema.String),
});
const Manifest = Schema.fromJsonString(Schema.Struct({ '@graph': Schema.Array(TestCase) }));

/** Tests deliberately not run, with the reason (by version and number). */
const HEAD_ATTRIBUTES = "effect-xml's HTML parser drops the attributes of a <head> start tag";
const PROCESSOR_GRAPH = 'needs the processor graph (rdfagraph=processor), which is not produced';
const VOCABULARY_EXPANSION =
  'needs vocabulary expansion (vocab_expansion=true), which fetches the vocabulary';
const skipList: ReadonlyArray<readonly [string, string]> = [
  ['rdfa1.1/0066', HEAD_ATTRIBUTES],
  ['rdfa1.1-lite/0066', HEAD_ATTRIBUTES],
  ['rdfa1.1/0252', HEAD_ATTRIBUTES],
  ['rdfa1.1/0264', HEAD_ATTRIBUTES],
  ['rdfa1.1-lite/0264', HEAD_ATTRIBUTES],
  ['rdfa1.1/0265', HEAD_ATTRIBUTES],
  ['rdfa1.1/0271', HEAD_ATTRIBUTES],
  ['rdfa1.1-lite/0238', PROCESSOR_GRAPH],
  ['rdfa1.1-lite/0239', PROCESSOR_GRAPH],
  ['rdfa1.1-lite/0313', PROCESSOR_GRAPH],
  ['rdfa1.1-lite/0240', VOCABULARY_EXPANSION],
  ['rdfa1.1-lite/0241', VOCABULARY_EXPANSION],
  ['rdfa1.1-lite/0242', VOCABULARY_EXPANSION],
];

const versions = ['rdfa1.1', 'rdfa1.1-lite'];
const cases = exists
  ? Schema.decodeSync(Manifest)(
      fs
        .readFileSync(path.join(root, 'manifest.jsonld'), 'utf8')
        .replaceAll('"expectedResults"', '"isExpected"'),
    )['@graph'].flatMap((test) =>
      versions
        .filter((v) => test.versions.includes(v) && test.hostLanguages.includes('html5'))
        .map((version) => ({ test, version })),
    )
  : [];

const skipped = (version: string, num: string) =>
  skipList.find(([key]) => key === `${version}/${num}`)?.[1];

describe.skipIf(!exists)('RDFa test suite (HTML5)', () => {
  it.effect.each(
    cases.filter(({ test, version }) => !Predicate.isString(skipped(version, test.num))),
  )('$version $test.num: $test.description', ({ test, version }) =>
    Effect.gen(function* () {
      const dir = path.join(root, 'test-cases', version, 'html5');
      const input = fs.readFileSync(path.join(dir, `${test.num}.html`), 'utf8');
      const query = fs.readFileSync(path.join(dir, `${test.num}.sparql`), 'utf8');
      const { dataset } = yield* Rdfa.parse(input, {
        baseIri: `${BASE}${version}/html5/${test.num}.html`,
      });
      const engine = Engine.make(yield* Store.makeMemory(dataset));
      const result = yield* engine.query(query);
      expect(Predicate.isTagged(result, 'Ask') && result.value).toBe(test.isExpected);
    }),
  );
});

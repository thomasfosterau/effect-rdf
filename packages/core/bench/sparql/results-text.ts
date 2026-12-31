/**
 * Benchmarks the TSV and CSV results parsers.
 *
 * Corpus: every SRX / SRJ results file in the SPARQL conformance suites,
 * re-serialised as TSV and CSV, plus a synthetic document of mixed terms.
 *
 *   node --experimental-strip-types bench/results-text.ts
 */
import * as Array from 'effect/Array';
import * as Order from 'effect/Order';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Term from '@thomasfosterau/effect-rdf/Term';
import * as B from '../../src/sparql/Bindings.ts';
import * as Results from '../../src/sparql/Results.ts';

const suites =
  process.env.RDF_TEST_SUITES ?? path.resolve(import.meta.dirname, '../../../../.test-suites');
const XSD = 'http://www.w3.org/2001/XMLSchema#';

const walk = (dir: string): Array<string> =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((dirent) => {
        const joinText = path.join(dir, dirent.name);
        return dirent.isDirectory() ? walk(joinText) : [joinText];
      })
    : [];

const sets: Array<Results.ResultSet> = walk(path.join(suites, 'rdf-tests/sparql')).flatMap(
  (file) => {
    const codec = file.endsWith('.srx')
      ? [Results.Xml]
      : file.endsWith('.srj')
        ? [Results.Json]
        : [];
    return codec.flatMap((resultsCodec) => {
      const parsed = Effect.runSync(
        Effect.result(resultsCodec.parse(fs.readFileSync(file, 'utf8'))),
      );
      return Result.isSuccess(parsed) && Predicate.isTagged(parsed.success, 'ResultSet')
        ? [parsed.success]
        : [];
    });
  },
);

const terms: Array<Term.GroundTerm> = [
  Term.namedNode('http://example.org/resource/item'),
  Term.blankNode('b0'),
  Term.literal('plain string with "quotes" and \\ escapes\nand a newline'),
  Term.literal('chat', 'fr'),
  Term.literal('مرحبا', { language: 'ar', direction: 'rtl' }),
  Term.literal('12345', Term.namedNode(`${XSD}integer`)),
  Term.literal('3.14', Term.namedNode(`${XSD}decimal`)),
  Term.literal('1.0e6', Term.namedNode(`${XSD}double`)),
  Term.literal('true', Term.namedNode(`${XSD}boolean`)),
  Term.literal('2024-01-01', Term.namedNode(`${XSD}date`)),
  Term.triple(
    Term.namedNode('http://example.org/s'),
    Term.namedNode('http://example.org/p'),
    Term.literal('o'),
  ),
];
const vars = ['a', 'b', 'c', 'd', 'e'];
sets.push({
  _tag: 'ResultSet',
  variables: vars,
  bindings: globalThis.Array.from({ length: 20_000 }, (_, index) =>
    B.fromEntries(
      vars.map(
        (value, innerIndex) => [value, terms[(index * 7 + innerIndex * 3) % terms.length]] as const,
      ),
    ),
  ),
});

const corpus = (codec: Results.ResultsCodec) => sets.map((set) => codec.serializeString(set));

const bench = (name: string, codec: Results.ResultsCodec) => {
  const docs = corpus(codec);
  const bytes = docs.reduce((total, doc) => total + doc.length, 0);
  const run = () => docs.forEach((doc) => Effect.runSync(codec.parse(doc)));
  globalThis.Array.from({ length: 5 }, run);
  const samples = globalThis.Array.from({ length: 15 }, () => {
    const nowValue = performance.now();
    run();
    return performance.now() - nowValue;
  });
  const median = Array.sort(samples, Order.Number)[Math.floor(samples.length / 2)] ?? 0;
  console.log(
    `${name}: ${docs.length} docs, ${(bytes / 1e6).toFixed(2)} MB, median ${median.toFixed(1)} ms` +
      ` (${(bytes / 1e3 / median).toFixed(1)} MB/s)`,
  );
};

bench('TSV', Results.Tsv);
bench('CSV', Results.Csv);

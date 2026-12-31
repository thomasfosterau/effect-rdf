/**
 * Benchmarks the ShExC parser on every `.shex` file in the shexTest suite
 * (schemas, negative syntax and structure, validation).
 *
 *   node --experimental-strip-types bench/shexc.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Order from 'effect/Order';
import * as ShExC from '../../src/shex/ShExC.ts';

const suites =
  process.env.RDF_TEST_SUITES ?? path.resolve(import.meta.dirname, '../../../../.test-suites');

const walk = (dir: string): Array<string> =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((dirent) => {
        const joinText = path.join(dir, dirent.name);
        return dirent.isDirectory() ? walk(joinText) : [joinText];
      })
    : [];

const docs = walk(path.join(suites, 'shexTest'))
  .filter((field) => field.endsWith('.shex') && !field.includes('node_modules'))
  .map((field) => ({ text: fs.readFileSync(field, 'utf8'), baseIri: `file://${field}` }));

const shape = (index: number) => `
# shape ${index}
ex:S${index} EXTRA a CLOSED {
  ex:name xsd:string MINLENGTH 1 MAXLENGTH 100 /^[A-Z]/i ;
  ex:age xsd:integer MININCLUSIVE 0 MAXEXCLUSIVE 150 ? ;
  ex:status [ ex:active ex:inactive "pending"@en <http://example.org/s>~ - <http://example.org/s/x> ] ;
  $ex:t${index} ( ex:knows @ex:S${(index + 1) % 2000} * | ^ex:member IRI @<S${index}b> {1,3} ) ;
  ex:label LITERAL OR ( BNODE AND NOT @ex:S0 ) // rdfs:comment 'a \\'label\\'' ;
  ex:score xsd:decimal TOTALDIGITS 5 FRACTIONDIGITS 2 + %ex:act{ print(o) %} ;
  &ex:t${index === 0 ? 1 : index - 1}
}
<S${index}b> { ex:p . ; ex:q [ 1 2.5 3e2 true ] }
`;
const big = [
  'PREFIX ex: <http://example.org/>',
  'PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>',
  'PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>',
  'BASE <http://example.org/base/>',
  ...globalThis.Array.from({ length: 2000 }, (_, index) => shape(index)),
].join('\n');

const bench = (name: string, inputs: ReadonlyArray<{ text: string; baseIri: string }>) => {
  const size = inputs.reduce((total, input) => total + input.text.length, 0);
  const run = () =>
    inputs.forEach((input) => {
      Effect.runSync(Effect.result(ShExC.parse(input.text, { baseIri: input.baseIri })));
    });
  // Warm up, then sample.
  Array.makeBy(5, run);
  const samples = Array.makeBy(15, () => {
    const nowValue = performance.now();
    run();
    return performance.now() - nowValue;
  });
  const sorted = Array.sort(samples, Order.Number);
  const median = sorted[Math.floor(samples.length / 2)] ?? 0;
  console.log(
    `${name}: ${inputs.length} docs, ${(size / 1e3).toFixed(0)} kB, median ${median.toFixed(1)} ms` +
      ` (${(size / 1e3 / median).toFixed(1)} MB/s)`,
  );
};

bench('shexTest', docs);
bench('synthetic', [{ text: big, baseIri: 'http://example.org/' }]);

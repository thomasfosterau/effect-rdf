/**
 * Benchmarks the N3 parser on every `.n3` and `.ttl` file in the W3C N3
 * test suites, and on a large synthetic document.
 *
 *   node --experimental-strip-types bench/n3.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Order from 'effect/Order';
import * as N3 from '../../src/n3/N3.ts';
import { big } from './synthetic.ts';

const suites =
  process.env.RDF_TEST_SUITES ?? path.resolve(import.meta.dirname, '../../../../.test-suites');

const walk = (dir: string): Array<string> =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((dirent) => {
        const joinText = path.join(dir, dirent.name);
        return dirent.isDirectory() ? walk(joinText) : [joinText];
      })
    : [];

const docs = walk(path.join(suites, 'N3'))
  .filter((field) => field.endsWith('.n3') || field.endsWith('.ttl'))
  .map((field) => ({ text: fs.readFileSync(field, 'utf8'), baseIri: `file://${field}` }));

const bench = (name: string, inputs: ReadonlyArray<{ text: string; baseIri: string }>) => {
  const size = inputs.reduce((total, input) => total + input.text.length, 0);
  const run = () => {
    inputs.forEach((input) =>
      Effect.runSync(Effect.result(N3.parse(input.text, { baseIri: input.baseIri }))),
    );
  };
  Array.makeBy(3, run);
  const samples = Array.makeBy(9, () => {
    const nowValue = performance.now();
    run();
    return performance.now() - nowValue;
  });
  const sorted = Array.sort(samples, Order.Number);
  const median = sorted[Math.floor(samples.length / 2)] ?? 0;
  console.log(
    `${name}: ${inputs.length} docs, ${(size / 1e6).toFixed(2)} MB, median ${median.toFixed(0)} ms` +
      ` (${(size / 1e3 / median).toFixed(1)} MB/s)`,
  );
};

bench('N3 suite', docs);
bench('synthetic', [{ text: big, baseIri: 'http://example.org/' }]);

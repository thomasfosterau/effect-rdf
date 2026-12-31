/**
 * Benchmarks the Turtle and TriG parsers on every `.ttl` / `.trig` file of
 * the W3C RDF 1.1 and 1.2 test suites and on large synthetic documents,
 * parsed whole and as a stream of 64 kB chunks.
 *
 *   node --experimental-strip-types bench/parser.ts
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Order from 'effect/Order';
import * as Stream from 'effect/Stream';
import { parseQuads, parseStream, type Syntax } from '../../src/turtle/internal/parse.ts';
import { format as trigFormat } from '../../src/turtle/TriG.ts';
import { format as turtleFormat } from '../../src/turtle/Turtle.ts';

const suites =
  process.env.RDF_TEST_SUITES ?? path.resolve(import.meta.dirname, '../../../../.test-suites');

const walk = (dir: string): Array<string> =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((dirent) => {
        const joinText = path.join(dir, dirent.name);
        return dirent.isDirectory() ? walk(joinText) : [joinText];
      })
    : [];

const turtle: Syntax = {
  name: 'Turtle',
  trig: false,
  trace: { module: 'Turtle', format: turtleFormat },
};
const trig: Syntax = { name: 'TriG', trig: true, trace: { module: 'TriG', format: trigFormat } };

interface Doc {
  readonly syntax: Syntax;
  readonly text: string;
  readonly baseIri: string;
}

const files = walk(path.join(suites, 'rdf-tests/rdf'));
const suite: Array<Doc> = files
  .filter((file) => file.endsWith('.ttl') || file.endsWith('.trig'))
  .map((file) => ({
    syntax: file.endsWith('.trig') ? trig : turtle,
    text: fs.readFileSync(file, 'utf8'),
    baseIri: `file://${file}`,
  }));

const block = (index: number) => `
ex:s${index} a ex:Thing ; rdfs:label "thing ${index}"@en , "chose ${index}"@fr ;
  ex:n ${index} , ${index}.5 , ${index}e3 , true ;
  ex:knows [ ex:p ex:o${index % 13} ; ex:q ( 1 2 "three" <http://example.org/four> ) ] ;
  ex:dt "2024-01-0${(index % 9) + 1}"^^xsd:date ; ex:text """long
string ${index} with "quotes" and \\u00e9scapes""" .
<http://example.org/r${index}> <http://example.org/p> <http://example.org/o${index}> .
_:b${index} ex:p "plain" ; ex:ref ex:s${index} .
<< ex:s${index} ex:p ex:o >> ex:certainty 0.${index % 10} .
ex:s${index} ex:claims ex:o ~ ex:r${index} {| ex:source <http://example.org/src> |} .
`;
const prologue = `@prefix ex: <http://example.org/> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
`;
const count = 20_000;
const bigTurtle =
  prologue + globalThis.Array.from({ length: count }, (_, index) => block(index)).join('');
const bigTrig =
  prologue +
  globalThis.Array.from(
    { length: count / 100 },
    (_, index) =>
      `GRAPH ex:g${index} {\n${globalThis.Array.from({ length: 100 }, (_block, position) => block(index * 100 + position)).join('')}}\n`,
  ).join('');
const ntriples = globalThis.Array.from(
  { length: 200_000 },
  (_, index) =>
    `<http://example.org/s${index % 997}> <http://example.org/p${index % 17}> "value ${index}" .\n` +
    `<http://example.org/s${index % 997}> <http://example.org/q> <http://example.org/o${index}> .\n`,
).join('');

const run = (doc: Doc, stream: boolean) => {
  const options = { baseIri: doc.baseIri };
  if (!stream) return Effect.runSync(Effect.result(parseQuads(doc.syntax, doc.text, options)));
  const chunks = globalThis.Array.from({ length: Math.ceil(doc.text.length / 65536) }, (_, index) =>
    doc.text.slice(index * 65536, (index + 1) * 65536),
  );
  return Effect.runSync(
    Effect.result(Stream.runDrain(parseStream(doc.syntax)(Stream.fromIterable(chunks), options))),
  );
};

const bench = (name: string, docs: ReadonlyArray<Doc>, stream = false, position = 9) => {
  const size = docs.reduce((total, doc) => total + doc.text.length, 0);
  const all = () => Array.forEach(docs, (doc) => run(doc, stream));
  Array.forEach(Array.range(1, 3), all);
  const samples = Array.makeBy(position, () => {
    const nowValue = performance.now();
    all();
    return performance.now() - nowValue;
  });
  const sorted = Array.sort(samples, Order.Number);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  console.log(
    `${name}: ${docs.length} docs, ${(size / 1e6).toFixed(2)} MB, median ${median.toFixed(1)} ms` +
      ` (${(size / 1e3 / median).toFixed(1)} MB/s)`,
  );
};

const base = 'http://example.org/base';
bench('suite', suite);
bench('synthetic Turtle', [{ syntax: turtle, text: bigTurtle, baseIri: base }]);
bench('synthetic Turtle, streamed', [{ syntax: turtle, text: bigTurtle, baseIri: base }], true);
bench('synthetic TriG', [{ syntax: trig, text: bigTrig, baseIri: base }]);
bench('N-Triples-like Turtle', [{ syntax: turtle, text: ntriples, baseIri: base }]);
bench('N-Triples-like Turtle, streamed', [{ syntax: turtle, text: ntriples, baseIri: base }], true);

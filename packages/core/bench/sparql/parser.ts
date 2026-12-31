/**
 * Benchmarks the SPARQL parser on every query (`.rq`) and update (`.ru`) of
 * the SPARQL conformance suites, and on large synthetic ones.
 *
 *   node --experimental-strip-types bench/parser.ts
 */
import * as Array from 'effect/Array';
import * as Order from 'effect/Order';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as Parser from '../../src/sparql/Parser.ts';

const suites =
  process.env.RDF_TEST_SUITES ?? path.resolve(import.meta.dirname, '../../../../.test-suites');

const walk = (dir: string): Array<string> =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((dirent) => {
        const joinText = path.join(dir, dirent.name);
        return dirent.isDirectory() ? walk(joinText) : [joinText];
      })
    : [];

const files = walk(path.join(suites, 'rdf-tests/sparql'));
const docs = files
  .filter((file) => file.endsWith('.rq') || file.endsWith('.ru'))
  .map((file) => ({
    text: fs.readFileSync(file, 'utf8'),
    update: file.endsWith('.ru'),
    baseIri: `file://${file}`,
  }));

const select = (index: number) => `
SELECT DISTINCT ?s ?label (COUNT(?o) AS ?n${index}) WHERE {
  ?s a ex:Thing ; rdfs:label ?label ; ex:p${index % 7} [ ex:q ?o ; ex:r ( 1 2 "three" ) ] .
  OPTIONAL { ?s ex:knows/ex:name* ?name FILTER (LANG(?name) = "en" && STRLEN(?name) > ${index % 5}) }
  { ?s ex:a ?a } UNION { ?s ^ex:b|ex:c ?a . BIND (CONCAT(STR(?a), "-${index}") AS ?x${index}) }
  MINUS { ?s ex:deleted true }
  VALUES ?k { ex:k1 ex:k2 "k3"@en 4.5 }
  FILTER (?o >= ${index} || REGEX(?label, "^a.*b$", "i") || ?o IN (1, 2, 3))
}
GROUP BY ?s ?label HAVING (COUNT(?o) > 1) ORDER BY DESC(?n${index}) ?s LIMIT 10 OFFSET ${index}
`;
const prologue = `PREFIX ex: <http://example.org/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
`;
const bigQuery = `${prologue}SELECT * WHERE {\n${globalThis.Array.from({ length: 400 }, (_, index) => `{ ${select(index)} }`).join(' UNION\n')}\n}`;
const bigUpdate = globalThis.Array.from(
  { length: 400 },
  (
    _,
    index,
  ) => `${prologue}INSERT DATA { ex:s${index} ex:p "v${index}"@en , ${index} , ex:o${index} . GRAPH ex:g { ex:s${index} ex:q ( 1 2 ) } } ;
DELETE { ?s ex:p ?o } INSERT { ?s ex:p2 [ ex:v ?o ] } WHERE { ?s ex:p ?o FILTER (isLiteral(?o) && ?o != ${index}) }`,
).join(' ;\n');

const bench = (
  name: string,
  inputs: ReadonlyArray<{ text: string; update: boolean; baseIri: string }>,
) => {
  const size = inputs.reduce((total, input) => total + input.text.length, 0);
  const run = () =>
    inputs.forEach((input) => {
      if (input.update) Parser.parseUpdateResult(input.text, { baseIri: input.baseIri });
      else Parser.parseQueryResult(input.text, { baseIri: input.baseIri });
    });
  globalThis.Array.from({ length: 3 }, run);
  const samples = globalThis.Array.from({ length: 11 }, () => {
    const nowValue = performance.now();
    run();
    return performance.now() - nowValue;
  });
  const median = Array.sort(samples, Order.Number)[Math.floor(samples.length / 2)] ?? 0;
  console.log(
    `${name}: ${inputs.length} docs, ${(size / 1e3).toFixed(0)} kB, median ${median.toFixed(1)} ms` +
      ` (${(size / 1e3 / median).toFixed(1)} MB/s)`,
  );
};

bench('suite', docs);
bench('synthetic query', [{ text: bigQuery, update: false, baseIri: 'http://example.org/' }]);
bench('synthetic update', [{ text: bigUpdate, update: true, baseIri: 'http://example.org/' }]);

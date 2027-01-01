// node run.mjs [store pattern]: a Markdown table of the time each store on disk takes to load the data and to answer each query.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { queries, ttl } from '../data.mjs';

const node = [process.execPath, '--experimental-strip-types', '--no-warnings', 'effect-rdf.mjs'];
// Jena follows a property path by recursion
const java = ['java', '-Xss256m', '-cp', 'jars/*', 'Stores.java'];
const python = ['.venv/bin/python', 'stores.py'];
const stores = {
  'effect-rdf, SQLite': [...node, 'sqlite'],
  'effect-rdf, PostgreSQL': [...node, 'postgres'],
  Oxigraph: [...python, 'oxigraph'],
  'Jena TDB2': [...java, 'jena'],
  'RDF4J native': [...java, 'rdf4j'],
  'RDFLib, SQLite': [...python, 'rdflib'],
};

const pattern = new RegExp(process.argv[2] ?? '');
const directory = mkdtempSync(join(tmpdir(), 'rdf-stores-'));
mkdirSync(join(directory, 'queries'));
writeFileSync(join(directory, 'data.ttl'), ttl());
for (const [name, query] of Object.entries(queries)) {
  writeFileSync(join(directory, 'queries', `${name}.rq`), query);
}

const time = (ms) =>
  Number.isNaN(ms)
    ? 'failed'
    : Number.isFinite(ms)
      ? `${ms < 10 ? ms.toFixed(2) : Math.round(ms)} ms`
      : 'over 30 s';

const chosen = Object.entries(stores).filter(
  ([name]) => pattern.test(name) && (!name.includes('PostgreSQL') || process.env.DATABASE_URL),
);
const columns = [];
// One at a time, so that no store competes with another for the processor
for (const [name, [command, ...args]] of chosen) {
  const database = mkdtempSync(join(directory, 'database-'));
  const options = { cwd: import.meta.dirname, maxBuffer: 2 ** 26 };
  const { stdout } = await promisify(execFile)(command, [...args, directory, database], options);
  const rows = stdout
    .trim()
    .split('\n')
    .map((line) => line.split('\t'))
    .map(([label, ms, count]) => [label, { ms: Number(ms.replace('inf', 'Infinity')), count }]);
  columns.push([name, new Map(rows)]);
}

console.log(`| Case | ${columns.map(([name]) => name).join(' | ')} |`);
console.log(`| --- |${' --- |'.repeat(columns.length)}`);
for (const label of ['load', ...Object.keys(queries)]) {
  const cells = columns.map(([, rows]) => rows.get(label));
  const counts = new Set(cells.filter(({ ms }) => Number.isFinite(ms)).map(({ count }) => count));
  const note = counts.size > 1 ? ` (results differ: ${[...counts].join(', ')})` : '';
  console.log(`| \`${label}\`${note} | ${cells.map(({ ms }) => time(ms)).join(' | ')} |`);
}

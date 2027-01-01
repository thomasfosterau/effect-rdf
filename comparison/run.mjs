// node run.mjs [case pattern] [library pattern]: a Markdown table of the median time of each contender.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cases } from './cases.mjs';

const BUDGET = '1000';
const [casePattern, libraryPattern] = process.argv.slice(2).map((text) => new RegExp(text));

const measure = async (name, library) => {
  const flags = ['--experimental-strip-types', '--no-warnings', 'measure.mjs'];
  const options = { cwd: import.meta.dirname, timeout: 180_000 };
  try {
    const args = [...flags, name, library, BUDGET];
    const { stdout } = await promisify(execFile)(process.execPath, args, options);
    return JSON.parse(stdout.trim().split('\n').at(-1));
  } catch (error) {
    return {
      failure: String(error.stderr || error.message).match(/^\w*Error.*$/m)?.[0] ?? 'failed',
    };
  }
};

const time = (ms) => `${ms < 10 ? ms.toFixed(2) : Math.round(ms)} ms`;

console.log('| Case | effect-rdf | Others |\n| --- | --- | --- |');
// One at a time, so that no contender competes with another for the processor
for (const [name, contenders] of Object.entries(cases)) {
  if (casePattern && !casePattern.test(name)) continue;
  const cells = {};
  const results = new Set();
  for (const library of Object.keys(contenders)) {
    if (libraryPattern && !libraryPattern.test(library)) continue;
    const { failure, median, result } = await measure(name, library);
    cells[library] = failure ?? time(median);
    if (result !== undefined) results.add(result);
  }
  const { 'effect-rdf': ours = '', ...others } = cells;
  const listed = Object.entries(others).map(([library, cell]) => `${library} ${cell}`);
  const note = results.size > 1 ? ` (results differ: ${[...results].join(', ')})` : '';
  console.log(`| ${name} | ${ours} | ${listed.join(', ')}${note} |`);
}

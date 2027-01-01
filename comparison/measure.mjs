// Times one contender in a process of its own, and prints the result as JSON.
import { cases } from './cases.mjs';

const WARM_UP = 5;
const [, , name, library, budget] = process.argv;

const run = await cases[name][library]();
const times = [];
let result;
const began = performance.now();
while (times.length < 3 * WARM_UP || performance.now() - began < Number(budget)) {
  const start = performance.now();
  result = await run();
  times.push(performance.now() - start);
  // A slow case is timed a few times, warmed up or not
  if (times.length >= 3 && performance.now() - began > 4 * Number(budget)) break;
}
const warm = times.slice(Math.min(WARM_UP, Math.floor(times.length / 3)));
const median = warm.toSorted((left, right) => left - right)[warm.length >> 1];
console.log(JSON.stringify({ first: times[0], median, result }));
process.exit(0);

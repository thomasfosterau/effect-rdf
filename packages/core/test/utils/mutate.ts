/**
 * Seeded mutations of valid input, for fuzz tests. The same seed always gives
 * the same text, so a failure replays.
 *
 * @module
 */

import * as Array from 'effect/Array';

/** A draw below `below`, from a seeded Lehmer generator. */
type Draw = (below: number) => number;

const drawFrom = (seed: number): Draw => {
  let state = (seed % 2147483646) + 1;
  return (below) => {
    state = (state * 48271) % 2147483647;
    return state % Math.max(1, below);
  };
};

/** Text that parsers tend to mishandle, whatever their format. */
const AWKWARD = [
  '\0',
  '\uFEFF',
  '\uD800',
  '\u{1D4B3}',
  '\r',
  '\n',
  '\t',
  ' ',
  '"',
  "'",
  '\\',
  '%',
  '-1',
  '1e999',
  '99999999999999999999',
  '__proto__',
  'toString',
] as const;

const pick = <A>(values: Array.NonEmptyReadonlyArray<A>, draw: Draw): A =>
  values[draw(values.length)] ?? values[0];

/** One edit of `text` between `from` and `to`, taking spliced text from `other`. */
type Edit = (text: string, from: number, to: number, other: string, draw: Draw) => string;

const EDITS: Array.NonEmptyReadonlyArray<Edit> = [
  // Delete, truncate.
  (text, from, to) => text.slice(0, from) + text.slice(to),
  (text, from) => text.slice(0, from),
  // Repeat a slice up to 32 times: what shows superlinear time and deep recursion.
  (text, from, to, _, draw) =>
    text.slice(0, from) + text.slice(from, to).repeat(2 ** draw(6)) + text.slice(from),
  // Insert awkward text, or replace a slice with one from another seed.
  (text, from, _to, _other, draw) => text.slice(0, from) + pick(AWKWARD, draw) + text.slice(from),
  (text, from, to, other, draw) => {
    const at = draw(other.length);
    return text.slice(0, from) + other.slice(at, at + draw(200)) + text.slice(to);
  },
  // Overwrite one character.
  (text, from, _to, _other, draw) =>
    text.slice(0, from) + String.fromCharCode(draw(128)) + text.slice(from + 1),
];

/** `seed`'s input: one of `samples` with one to five edits, at most 20,000 characters. */
export const mutate = (samples: Array.NonEmptyReadonlyArray<string>, seed: number): string => {
  const draw = drawFrom(seed);
  return Array.reduce(Array.range(0, draw(5)), pick(samples, draw), (text) => {
    const from = draw(text.length + 1);
    const to = Math.min(text.length, from + 1 + draw(120));
    return pick(EDITS, draw)(text, from, to, pick(samples, draw), draw).slice(0, 20_000);
  });
};

/**
 * Which strings satisfy a set of constraints (length facets, patterns, the
 * string datatypes, and the negations of these). Each is a regular language,
 * so a search over the product of their automata finds as many members as are
 * asked for, or all of them.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Regex from '../../internal/regex.ts';
import { isValidText } from '../../internal/xmlChars.ts';

type State = ReadonlyArray<number>;

/**
 * An automaton over code points. The empty state is dead: nothing leads from
 * it to acceptance.
 *
 * @internal
 */
export interface Machine {
  readonly key: string;
  readonly start: State;
  readonly step: (state: State, cp: number) => State;
  readonly accepts: (state: State) => boolean;
  readonly tests: ReadonlyArray<(cp: number) => boolean>;
}

/**
 * The strings that every machine accepts; with `positive` false, those that
 * some machine does not.
 *
 * @internal
 */
export interface Constraint {
  readonly positive: boolean;
  readonly machines: ReadonlyArray<Machine>;
}

const DEAD: State = [];

/**
 * The strings of at least `min` and at most `max` characters.
 *
 * @internal
 */
export const length = (min: number, max: number): Machine => {
  const last = Number.isFinite(max) ? max : min;
  return {
    key: `length ${min} ${max}`,
    start: min > max ? DEAD : [0],
    step: ([count]) =>
      count === undefined || (count >= max && Number.isFinite(max))
        ? DEAD
        : [Math.min(count + 1, last)],
    accepts: ([count]) => count !== undefined && count >= min,
    tests: [],
  };
};

/** `^` and `$` are ordinary characters in an XSD pattern, which always matches the whole value. */
const escapeAnchors = (pattern: string): string => {
  let depth = 0;
  let out = '';
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern.charAt(index);
    if (char === '\\') {
      out += char + pattern.charAt(index + 1);
      index++;
      continue;
    }
    if (char === '[') depth++;
    else if (char === ']') depth--;
    out += depth === 0 && (char === '^' || char === '$') ? `\\${char}` : char;
  }
  return out;
};

/**
 * The strings an XSD pattern matches; `None` for a pattern that is malformed
 * or is not a regular expression in the strict sense.
 *
 * @internal
 */
export const pattern = (source: string): Option.Option<Machine> =>
  Option.map(
    Option.flatMap(
      Result.getSuccess(Regex.compileCached(escapeAnchors(source), 'xpath')),
      Regex.automaton,
    ),
    (automaton) => ({ ...automaton, key: `pattern ${source}` }),
  );

const NORMALIZED = '[^\\t\\n\\r]*';
const TOKEN = '([^\\t\\n\\r ]+( [^\\t\\n\\r ]+)*)?';

/**
 * The patterns of the datatypes derived from `xsd:string`, by local name.
 *
 * @internal
 */
export const derived: ReadonlyMap<string, string> = new Map([
  ['normalizedString', NORMALIZED],
  ['token', TOKEN],
  ['language', '[a-zA-Z]{1,8}(-[a-zA-Z0-9]{1,8})*'],
  ['NMTOKEN', '\\c+'],
  ['Name', '\\i\\c*'],
  ['NCName', '[\\i-[:]][\\c-[:]]*'],
]);

/** Every string. */
const ANY: Machine = {
  key: 'any',
  start: [0],
  step: () => [0],
  accepts: () => true,
  tests: [],
};

/**
 * The strings of a datatype derived from `xsd:string`.
 *
 * @internal
 */
export const ofDatatype = (local: string): Machine =>
  local === 'string'
    ? ANY
    : Option.getOrElse(
        Option.flatMap(Option.fromNullishOr(derived.get(local)), pattern),
        () => ANY,
      );

/** Planes 4 to 13 are unassigned, and the last two are for private use: one sample of each does. */
const RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x9, 0xd7ff],
  [0xe000, 0x3ffff],
  [0x40000, 0x40010],
  [0xe0000, 0xe01ff],
  [0xf0000, 0xf0010],
];

const alphabets = MutableHashMap.empty<string, ReadonlyArray<ReadonlyArray<number>>>();

/** The code points in classes the machines can't tell apart, with up to `count` of each. */
const alphabetOf = (
  machines: ReadonlyArray<Machine>,
  count: number,
): ReadonlyArray<ReadonlyArray<number>> => {
  const key = `${count} ${Array.dedupe(machines.map((machine) => machine.key)).join('\n')}`;
  const known = MutableHashMap.get(alphabets, key);
  if (Option.isSome(known)) return known.value;
  const tests = machines.flatMap((machine) => machine.tests);
  const classes = new Map<string, Array<number>>();
  RANGES.forEach(([from, to]) => {
    for (let cp = from; cp <= to; cp++) {
      const signature = tests.map((test) => (test(cp) ? '1' : '0')).join('');
      const members = classes.get(signature);
      if (members !== undefined && members.length >= count) continue;
      if (!isValidText(String.fromCodePoint(cp))) continue;
      if (members === undefined) classes.set(signature, [cp]);
      else members.push(cp);
    }
  });

  const alphabet = [...classes.values()];
  if (MutableHashMap.size(alphabets) > 100) MutableHashMap.clear(alphabets);
  MutableHashMap.set(alphabets, key, alphabet);
  return alphabet;
};

const MAX_STATES = 20_000;

/** A string the search has got to, and the state that each machine is in after it. */
interface Reached {
  readonly states: ReadonlyArray<State>;
  readonly text: string;
}

/**
 * Up to `count` strings that satisfy every constraint, shortest first: fewer
 * only if there are no more. `None` if the search was given up.
 *
 * @internal
 */
export const members = (
  constraints: ReadonlyArray<Constraint>,
  count: number,
): Option.Option<ReadonlyArray<string>> => {
  const machines = constraints.flatMap((constraint) => constraint.machines);
  const alphabet = alphabetOf(machines, count);
  // Where each constraint's machines start in the list of all of them.
  const spans = Array.mapAccum(constraints, 0, (at, { positive, machines: own }) => [
    at + own.length,
    { positive, from: at, to: at + own.length },
  ])[1];
  const statesOf = (states: ReadonlyArray<State>) =>
    spans.map(({ positive, from, to }) => ({
      positive,
      states: Array.zip(machines.slice(from, to), states.slice(from, to)),
    }));
  const holds = (states: ReadonlyArray<State>): boolean =>
    statesOf(states).every(
      ({ positive, states: own }) =>
        own.every(([machine, state]) => machine.accepts(state)) === positive,
    );
  const isDead = (states: ReadonlyArray<State>): boolean =>
    statesOf(states).some(
      ({ positive, states: own }) =>
        positive && own.some(([, state]) => Array.isReadonlyArrayEmpty(state)),
    );
  /** The states that each character of the alphabet leads to. */
  const successors = ({ states, text }: Reached): ReadonlyArray<Reached> =>
    alphabet.flatMap((cps) => {
      const [first = 0] = cps;
      const after = Array.zipWith(machines, states, (machine, state) => machine.step(state, first));
      return cps.map((cp) => ({ states: after, text: text + String.fromCodePoint(cp) }));
    });
  const visits = new Map<string, number>();
  /** A state reached `count` times has already led to every string it is needed for. */
  const isNew = (states: ReadonlyArray<State>): boolean => {
    const key = states.join(';');
    const visited = visits.get(key) ?? 0;
    if (visited >= count) return false;
    visits.set(key, visited + 1);
    return true;
  };
  const found: Array<string> = [];
  let layer: ReadonlyArray<Reached> = [
    { states: machines.map((machine) => machine.start), text: '' },
  ];
  while (Array.isReadonlyArrayNonEmpty(layer)) {
    const live = layer.filter(({ states }) => !isDead(states) && isNew(states));
    if (visits.size > MAX_STATES) return Option.none();
    found.push(...live.filter(({ states }) => holds(states)).map(({ text }) => text));
    if (found.length >= count) return Option.some(found.slice(0, count));
    layer = live.flatMap(successors);
  }
  return Option.some(found);
};

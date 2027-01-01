/**
 * Applies rules until nothing new follows, looking in each round only for what
 * the facts of the last one lead to (semi-naive evaluation).
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as V from '../../sparql/internal/values.ts';
import type { Context } from './builtins.ts';
import { type Clause, type Operand, planOf, type Step } from './compiler.ts';
import type { Relation } from './facts.ts';
import { LimitExceeded, type Value, type Values } from './values.ts';

/** How many steps to take before letting other fibers run. */
const SLICE = 20_000;

/**
 * Counts the work done for one question.
 *
 * @internal
 */
export class Budget {
  steps = 0;
  #pause = SLICE;
  readonly #max: number;

  constructor(max: number) {
    this.#max = max;
  }

  charge(steps: number): void {
    this.steps += steps;
    if (this.steps > this.#max)
      throw new LimitExceeded(`No answer after ${this.#max} steps (see \`maxSteps\`)`);
  }

  /** Whether it is time to let other fibers run. */
  isDue(): boolean {
    if (this.steps < this.#pause) return false;
    this.#pause = this.steps + SLICE;
    return true;
  }
}

/**
 * The values of a clause's variables, by number. Those before the current
 * step's are set.
 *
 * @internal
 */
export type Solution = ReadonlyArray<Value>;

type Row = Array<Value>;

/** Where a step is in what it has to try. */
interface Cursor {
  /** For a scan of certain facts, their positions; otherwise every position is tried. */
  positions: Option.Option<ReadonlyArray<number>>;
  items: ReadonlyArray<Value>;
  next: number;
  end: number;
}

const valueOf = (operand: Operand, row: Solution): Value =>
  Predicate.isNumber(operand)
    ? // Planning orders the steps so that each variable a step uses is set.
      (row[operand] ?? V.fail('Unbound variable'))
    : operand;

/** The first index in `positions` (which ascend) of a position from `least` on. */
const firstFrom = (positions: ReadonlyArray<number>, least: number): number => {
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((positions[middle] ?? 0) < least) low = middle + 1;
    else high = middle;
  }
  return low;
};

const startScan = (
  { relation, range, places, values }: Extract<Step, { _tag: 'Scan' }>,
  row: Row,
  cursor: Cursor,
): void => {
  const from = range === 'New' ? relation.old : 0;
  const to = range === 'Old' ? relation.old : relation.known;
  if (Array.isReadonlyArrayEmpty(places)) {
    cursor.positions = Option.none();
    cursor.next = from;
    cursor.end = to;
    return;
  }
  const positions = relation.find(
    places,
    values.map((operand) => valueOf(operand, row)),
  );
  cursor.positions = Option.some(positions);
  cursor.next = from === 0 ? 0 : firstFrom(positions, from);
  cursor.end = firstFrom(positions, to);
};

/** Tries the next fact of a scan. */
const matches = (
  { relation, binds, repeats }: Extract<Step, { _tag: 'Scan' }>,
  position: number,
  row: Row,
): boolean => {
  const tuple = relation.tuples[position];
  if (tuple === undefined) return false;
  for (const [place, variable] of binds) {
    const value = tuple[place];
    if (value !== undefined) row[variable] = value;
  }
  return repeats.every(([place, variable]) => tuple[place] === row[variable]);
};

/** Takes a step that has one outcome: whether it holds. */
const holds = (step: Exclude<Step, { _tag: 'Scan' | 'Items' }>, row: Row, context: Context) => {
  if (Predicate.isTagged(step, 'Same')) return valueOf(step.left, row) === valueOf(step.right, row);
  if (Predicate.isTagged(step, 'Copy')) {
    row[step.variable] = valueOf(step.from, row);
    return true;
  }
  if (Predicate.isTagged(step, 'Contains'))
    return itemsOf(step.list, row, context).includes(valueOf(step.item, row));
  const args = step.args.map((operand) => valueOf(operand, row));
  if (Predicate.isTagged(step, 'Test')) return step.builtIn.apply(args, context);
  const value = step.builtIn.apply(args, context);
  if (step.isBound || !Predicate.isNumber(step.result)) return value === valueOf(step.result, row);
  row[step.result] = value;
  return true;
};

const itemsOf = (list: Operand, row: Row, { values, charge }: Context): ReadonlyArray<Value> => {
  const value = valueOf(list, row);
  if (Predicate.isTagged(value, 'List')) charge(value.length);
  return Option.getOrElse(values.items(value), () => V.fail('Expected a list'));
};

/**
 * Finds every solution of the steps. It yields when it is time to let other
 * fibers run, and stops once `found` returns false.
 *
 * @yields Nothing, to pause.
 * @internal
 */
export function* solve(
  steps: ReadonlyArray<Step>,
  values: Values,
  budget: Budget,
  found: (row: Solution) => boolean,
): Generator<void, void> {
  const context: Context = { values, charge: (count) => budget.charge(count) };
  const row: Row = [];
  const cursors = steps.map((): Cursor => ({
    positions: Option.none(),
    items: [],
    next: 0,
    end: 0,
  }));

  const start = (step: Step, cursor: Cursor): void => {
    cursor.next = 0;
    cursor.end = 1;
    if (Predicate.isTagged(step, 'Scan')) {
      startScan(step, row, cursor);
    } else if (Predicate.isTagged(step, 'Items')) {
      const items = V.catchEvalFailure(() => itemsOf(step.list, row, context));
      cursor.items = Result.getOrElse(items, () => []);
      cursor.end = cursor.items.length;
    }
  };

  /** Goes to the next outcome of a step that holds. False when there is none left. */
  const advance = (step: Step, cursor: Cursor): boolean => {
    while (cursor.next < cursor.end) {
      const index = cursor.next++;
      budget.charge(1);
      if (Predicate.isTagged(step, 'Scan')) {
        const position = Option.isSome(cursor.positions)
          ? (cursor.positions.value[index] ?? -1)
          : index;
        if (matches(step, position, row)) return true;
      } else if (Predicate.isTagged(step, 'Items')) {
        const item = cursor.items[index];
        if (item !== undefined) row[step.variable] = item;
        return true;
      } else if (
        Result.getOrElse(
          V.catchEvalFailure(() => holds(step, row, context)),
          () => false,
        )
      )
        return true;
    }
    return false;
  };

  let depth = 0;
  let isEntering = true;
  while (depth >= 0) {
    if (budget.isDue()) yield;
    const step = steps[depth];
    const cursor = cursors[depth];
    if (step === undefined || cursor === undefined) {
      if (!found(row)) return;
      depth--;
      isEntering = false;
      continue;
    }
    if (isEntering) start(step, cursor);
    isEntering = advance(step, cursor);
    depth += isEntering ? 1 : -1;
  }
}

/** A clause with its steps for each conjunct that can use a fact of the last round. */
interface Prepared {
  readonly clause: Clause;
  readonly scans: ReadonlyArray<{ readonly index: number; readonly relation: Relation }>;
  readonly plans: Map<number, ReadonlyArray<Step>>;
}

/** The steps of a clause, which was checked to have them. */
const stepsOf = (clause: Clause, fresh: Option.Option<number>): ReadonlyArray<Step> =>
  Option.getOrElse(planOf(clause, fresh), () => []);

/** Starts a round with the facts that the last one found. False if there are none. */
const advanced = (relations: ReadonlyArray<Relation>): boolean => {
  for (const relation of relations) {
    relation.old = relation.known;
    relation.known = relation.tuples.length;
  }
  return relations.some(({ old, known }) => old !== known);
};

/**
 * Adds what follows to the relations. `add` adds a fact to one. It stops, and
 * returns true, as soon as the body of one of the `goals` has a solution.
 *
 * @yields Nothing, to pause.
 * @internal
 */
export function* saturate(
  clauses: ReadonlyArray<Clause>,
  goals: ReadonlyArray<Clause>,
  relations: ReadonlyArray<Relation>,
  values: Values,
  budget: Budget,
  add: (relation: Relation, tuple: ReadonlyArray<Value>) => void,
): Generator<void, boolean> {
  const prepared = [...clauses, ...goals].map((clause): Prepared => ({
    clause,
    scans: clause.body.flatMap((conjunct, index) =>
      Predicate.isTagged(conjunct, 'Scan') ? [{ index, relation: conjunct.relation }] : [],
    ),
    plans: new Map(),
  }));

  const outcome = { isMet: false };
  /** Finds the solutions of a clause, until one meets a goal. */
  const run = (clause: Clause, steps: ReadonlyArray<Step>): Iterable<void> =>
    outcome.isMet
      ? []
      : solve(steps, values, budget, (row) => {
          outcome.isMet = goals.includes(clause);
          for (const { relation, args } of clause.head)
            add(
              relation,
              args.map((operand) => valueOf(operand, row)),
            );
          return !outcome.isMet;
        });

  /** A clause by each of its conjuncts that the last round has a fact for. */
  const due = ({ clause, plans, scans }: Prepared) =>
    scans
      .filter(({ relation }) => relation.old !== relation.known)
      .map(({ index }) => {
        const known = plans.get(index);
        if (known !== undefined) return { clause, steps: known };
        budget.charge(clause.body.length);
        const steps = stepsOf(clause, Option.some(index));
        plans.set(index, steps);
        return { clause, steps };
      });

  // Without anything to look up, a clause has the same solutions in every round.
  for (const { clause, scans } of prepared)
    if (Array.isReadonlyArrayEmpty(scans)) yield* run(clause, stepsOf(clause, Option.none()));

  while (!outcome.isMet && advanced(relations)) {
    for (const { clause, steps } of prepared.flatMap(due)) yield* run(clause, steps);
  }

  return outcome.isMet;
}

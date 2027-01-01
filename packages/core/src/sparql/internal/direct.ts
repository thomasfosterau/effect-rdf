/**
 * Evaluates the operators that take solutions one at a time over a snapshot of a store, without
 * a stream between them. An `OPTIONAL`, an `EXISTS` and a join run their right side for every
 * solution of their left, where setting up a stream costs more than the lookups.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Iterable from 'effect/Iterable';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Stream from 'effect/Stream';
import type * as Term from '../../Term.ts';
import type * as Algebra from '../Algebra.ts';
import * as B from '../Bindings.ts';
import * as Expression from '../Expression.ts';
import { isUnit } from './bindJoin.ts';
import { PAUSE, PatternJoin, pick, type Snapshot } from './patternJoin.ts';
import { namesOf, NO_NAMES, Row, termsOf } from './row.ts';

type Bindings = B.Bindings;

/** The solutions of an operator, given the one that flows into it, lazily. */
export type Solve = (snapshot: Snapshot, context: Bindings) => Iterable<Bindings>;

/** What an operator is evaluated in: one graph, and the query's expression context. */
export interface Scope {
  readonly graph: Term.Graph;
  readonly expr: Expression.Context;
}

const isSolution = (solution: Bindings): boolean => solution !== PAUSE;

// -----------------------------------------------------------------------------
// Expressions
// -----------------------------------------------------------------------------

/** The `EXISTS` nodes of an expression, outside other `EXISTS` nodes. */
const existsIn = (expression: Algebra.Expression): ReadonlyArray<Algebra.ExistsExpression> => {
  if (Predicate.isTagged(expression, 'Exists')) return [expression];
  return Predicate.isTagged(expression, 'Operation') ||
    Predicate.isTagged(expression, 'FunctionCall')
    ? expression.args.flatMap(existsIn)
    : [];
};

/** The context an expression is evaluated in, if its `EXISTS` patterns can be solved here. */
const contextFor = (
  expression: Algebra.Expression,
  scope: Scope,
): Option.Option<(snapshot: Snapshot) => Expression.Context> => {
  const nodes = existsIn(expression);
  if (Array.isReadonlyArrayEmpty(nodes)) return Option.some(() => scope.expr);
  return Option.map(
    Option.all(nodes.map((node) => directly(node.input, scope))),
    (solves) => (snapshot) => ({
      ...scope.expr,
      exists: (node, solution) => {
        const solve = solves[nodes.indexOf(node)];
        return solve !== undefined && Iterable.some(solve(snapshot, solution), isSolution);
      },
    }),
  );
};

// -----------------------------------------------------------------------------
// Operators
// -----------------------------------------------------------------------------

function* filter(
  solutions: Iterable<Bindings>,
  expression: Algebra.Expression,
  context: Expression.Context,
  snapshot: Snapshot,
): Generator<Bindings> {
  const test = Expression.tester(expression, context);
  for (const solution of solutions) {
    if (solution === PAUSE || test(solution)) yield solution;
    else if (snapshot.isPauseDue) yield PAUSE;
  }
}

function* join(
  left: Iterable<Bindings>,
  right: (solution: Bindings) => Iterable<Bindings>,
): Generator<Bindings> {
  for (const solution of left) {
    if (solution === PAUSE) yield PAUSE;
    else yield* right(solution);
  }
}

function* leftJoin(
  left: Iterable<Bindings>,
  right: (solution: Bindings) => Iterable<Bindings>,
): Generator<Bindings> {
  for (const solution of left) {
    let isMatched = solution === PAUSE;
    if (isMatched) yield PAUSE;
    else
      for (const extended of right(solution)) {
        isMatched ||= extended !== PAUSE;
        yield extended;
      }
    if (!isMatched) yield solution;
  }
}

function* union(left: Iterable<Bindings>, right: () => Iterable<Bindings>): Generator<Bindings> {
  yield* left;
  yield* right();
}

function* mapped(
  solutions: Iterable<Bindings>,
  transform: (solution: Bindings) => Bindings,
): Generator<Bindings> {
  for (const solution of solutions) yield solution === PAUSE ? PAUSE : transform(solution);
}

/** Restricts solutions to `variables`, working out which terms to keep once for each pattern. */
export const projection = (
  variables: ReadonlyArray<Term.Variable>,
): ((solution: Bindings) => Bindings) => {
  // `SELECT ?a ?a` names a variable twice
  const wanted = Array.dedupe(variables.map((variable) => variable.value));
  let from = NO_NAMES;
  let names = NO_NAMES;
  let slots: ReadonlyArray<number> = [];
  return (solution) => {
    const { map } = solution;
    if (!(map instanceof Row)) return B.project(solution, wanted);
    if (map.names !== from) {
      from = map.names;
      names = wanted.filter((name) => map.has(name));
      slots = names.map((name) => map.names.indexOf(name));
    }
    return names.length === map.size
      ? solution
      : new B.Bindings(new Row(names, pick(map.terms, slots)));
  };
};

/** Binds a variable that solutions don't bind yet to the value of an expression, if it has one. */
const extension = (
  name: string,
  expression: Algebra.Expression,
  context: Expression.Context,
): ((solution: Bindings) => Bindings) => {
  let from = NO_NAMES;
  let names = NO_NAMES;
  return (solution) => {
    const { map } = solution;
    if (map.has(name)) return solution;
    const term = Expression.evaluateOrUndefined(expression, solution, context);
    if (term === undefined) return solution;
    const before = namesOf(map);
    if (before !== from) {
      from = before;
      names = [...before, name];
    }
    return new B.Bindings(new Row(names, [...termsOf(map), term]), solution.origin ?? solution);
  };
};

/** Evaluates an operator from a solution its patterns extend, as the right side of a join. */
const extending = (op: Algebra.Operation, scope: Scope): Option.Option<Solve> => {
  if (Predicate.isTagged(op, 'Bgp')) {
    if (!Array.isReadonlyArrayNonEmpty(op.patterns)) {
      return Option.some((_snapshot, solution) => [solution]);
    }
    const patterns = new PatternJoin(op.patterns, scope.graph);
    return Option.some((snapshot, solution) => patterns.solutions(snapshot, solution));
  }
  if (!Predicate.isTagged(op, 'Join')) return Option.none();
  return Option.map(
    Option.all([extending(op.left, scope), extending(op.right, scope)]),
    ([left, right]): Solve =>
      (snapshot, solution) =>
        join(left(snapshot, solution), (extended) => right(snapshot, extended)),
  );
};

/** The left side of a join, through which the context solution flows if it is the empty pattern. */
const leftOf = (op: Algebra.Operation, scope: Scope): Option.Option<Solve> =>
  isUnit(op) ? Option.some((_snapshot, context) => [context]) : directly(op, scope);

const filtered = (op: Algebra.Filter, scope: Scope): Option.Option<Solve> =>
  Option.map(
    Option.all([directly(op.input, scope), contextFor(op.expression, scope)]),
    ([input, context]): Solve =>
      (snapshot, solution) =>
        filter(input(snapshot, solution), op.expression, context(snapshot), snapshot),
  );

const optional = (op: Algebra.LeftJoin, scope: Scope): Option.Option<Solve> => {
  const { expression } = op;
  const sides = Option.all([leftOf(op.left, scope), extending(op.right, scope)]);
  if (expression === undefined) {
    return Option.map(
      sides,
      ([left, right]): Solve =>
        (snapshot, context) =>
          leftJoin(left(snapshot, context), (solution) => right(snapshot, solution)),
    );
  }
  return Option.map(
    Option.all([sides, contextFor(expression, scope)]),
    ([[left, right], contextOf]): Solve =>
      (snapshot, solution) => {
        const context = contextOf(snapshot);
        return leftJoin(left(snapshot, solution), (given) =>
          filter(right(snapshot, given), expression, context, snapshot),
        );
      },
  );
};

const extended = (op: Algebra.Extend, scope: Scope): Option.Option<Solve> =>
  Option.map(
    Option.all([leftOf(op.input, scope), contextFor(op.expression, scope)]),
    ([input, context]): Solve =>
      (snapshot, solution) =>
        mapped(
          input(snapshot, solution),
          extension(op.variable.value, op.expression, context(snapshot)),
        ),
  );

/** A projection, done while joining if it is right over the patterns: most of a query's rows are. */
const projected = (op: Algebra.Project, scope: Scope): Option.Option<Solve> => {
  const { input, variables } = op;
  if (Predicate.isTagged(input, 'Bgp') && Array.isReadonlyArrayNonEmpty(input.patterns)) {
    const wanted = Array.dedupe(variables.map((variable) => variable.value));
    // Joins of triple terms with variables keep them all
    const keep = projection(variables);
    const patterns = new PatternJoin(input.patterns, scope.graph, wanted);
    return Option.some((snapshot) =>
      patterns.isFlat
        ? patterns.solutions(snapshot, B.empty)
        : mapped(patterns.solutions(snapshot, B.empty), keep),
    );
  }
  return Option.map(
    directly(input, scope),
    (solve): Solve =>
      (snapshot, context) =>
        mapped(solve(snapshot, context), projection(variables)),
  );
};

/**
 * How to evaluate an operator directly, or `None` for one that needs all of its solutions, a
 * property path or another service.
 */
export const directly = (op: Algebra.Operation, scope: Scope): Option.Option<Solve> => {
  if (Predicate.isTagged(op, 'Bgp')) {
    const solve = extending(op, scope);
    return isUnit(op)
      ? solve
      : Option.map(
          solve,
          (run): Solve =>
            (snapshot) =>
              run(snapshot, B.empty),
        );
  }
  if (Predicate.isTagged(op, 'Filter')) return filtered(op, scope);
  if (Predicate.isTagged(op, 'LeftJoin')) return optional(op, scope);
  if (Predicate.isTagged(op, 'Extend')) return extended(op, scope);
  if (Predicate.isTagged(op, 'Values')) return Option.some(() => op.bindings);
  if (Predicate.isTagged(op, 'Join')) {
    return Option.map(
      Option.all([leftOf(op.left, scope), extending(op.right, scope)]),
      ([left, right]): Solve =>
        (snapshot, context) =>
          join(left(snapshot, context), (solution) => right(snapshot, solution)),
    );
  }
  if (Predicate.isTagged(op, 'Union')) {
    return Option.map(
      Option.all([directly(op.left, scope), directly(op.right, scope)]),
      ([left, right]): Solve =>
        (snapshot, context) =>
          union(left(snapshot, context), () => right(snapshot, context)),
    );
  }
  if (Predicate.isTagged(op, 'Project')) return projected(op, scope);
  return Option.none();
};

// -----------------------------------------------------------------------------
// Streaming
// -----------------------------------------------------------------------------

/**
 * The solutions as a stream, in chunks of at most `chunkSize`. The fiber yields after each: a snapshot is
 * read synchronously, so without this a large join holds the thread for seconds, keeping other
 * requests waiting and timeouts from firing.
 */
export const streamed = (
  solve: Solve,
  snapshot: Snapshot,
  context: Bindings,
  chunkSize: number,
): Stream.Stream<Bindings> =>
  Stream.suspend(() => {
    const solutions = solve(snapshot, context)[Symbol.iterator]();
    return Stream.paginate(solutions, (rest) => {
      const chunk: Array<Bindings> = [];
      while (chunk.length < chunkSize) {
        const solution = rest.next();
        if (solution.done === true) {
          return Effect.succeed([chunk, Option.none<Iterator<Bindings>>()] as const);
        }
        if (solution.value === PAUSE) break;
        chunk.push(solution.value);
      }
      snapshot.paused();
      return Effect.as(Effect.yieldNow, [chunk, Option.some(rest)] as const);
    });
  });

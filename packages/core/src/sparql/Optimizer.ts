/**
 * A simple, semantics-preserving algebra optimizer:
 *
 * - **Filter pushdown**: conjunctive filter conditions are pushed below
 *   `Join` and into the left side of `LeftJoin` / `Minus` when all their
 *   variables are certainly bound there (and they contain no `EXISTS`).
 * - **BGP join ordering**: the triple patterns of each BGP are reordered
 *   greedily by estimated selectivity (using `QuadStore.estimate` when the
 *   store provides it, and a static heuristic otherwise), preferring
 *   patterns connected to already-bound variables.
 *
 * Patterns inside `EXISTS` are left untouched.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as HashSet from 'effect/HashSet';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Term from '../Term.ts';
import * as Algebra from './Algebra.ts';
import type * as Ast from './Ast.ts';
import * as StringMap from './internal/stringMap.ts';
import type * as Store from './Store.ts';

/**
 * Inputs of the optimizer.
 *
 * @since 0.1.0
 * @category models
 */
export interface OptimizerContext {
  readonly store: Store.QuadStoreShape;
  readonly dataset: Store.DatasetSpec;
  readonly graph: Store.ActiveGraph;
}

const conjuncts = (expression: Algebra.Expression): Array<Algebra.Expression> =>
  Predicate.isTagged(expression, 'Operation') && expression.operator === '&&'
    ? expression.args.flatMap(conjuncts)
    : [expression];

const conjunction = (es: ReadonlyArray<Algebra.Expression>): Algebra.Expression =>
  es.reduce((accumulated, expression) => ({
    _tag: 'Operation',
    operator: '&&',
    args: [accumulated, expression],
  }));

const subset = (left: HashSet.HashSet<string>, right: HashSet.HashSet<string>): boolean =>
  globalThis.Array.from(left).every((text) => HashSet.has(right, text));

/** Pushes one filter condition as deep as possible; `None` if it cannot move. */
const push = (
  expression: Algebra.Expression,
  op: Algebra.Operation,
): Option.Option<Algebra.Operation> => {
  const vars = Algebra.expressionVariables(expression);
  return Match.value(op).pipe(
    Match.tag('Join', (join): Option.Option<Algebra.Operation> => {
      if (subset(vars, Algebra.certainVariables(join.left))) {
        return Option.some({ ...join, left: pushOrWrap(expression, join.left) });
      }
      if (subset(vars, Algebra.certainVariables(join.right))) {
        return Option.some({ ...join, right: pushOrWrap(expression, join.right) });
      }
      return Option.none();
    }),
    Match.tag('LeftJoin', 'Minus', (options) =>
      subset(vars, Algebra.certainVariables(options.left))
        ? Option.some({ ...options, left: pushOrWrap(expression, options.left) })
        : Option.none(),
    ),
    Match.tag('Filter', (filter) =>
      Option.some({ ...filter, input: pushOrWrap(expression, filter.input) }),
    ),
    Match.orElse(() => Option.none()),
  );
};

const pushOrWrap = (expression: Algebra.Expression, op: Algebra.Operation): Algebra.Operation =>
  Option.getOrElse(push(expression, op), () => Algebra.filter(expression, op));

const pushFilters = (op: Algebra.Operation): Algebra.Operation =>
  Algebra.transform(op, (operation) => {
    if (!Predicate.isTagged(operation, 'Filter')) return operation;
    // The conditions that stay, and the input with the others pushed in.
    const kept: Array<Algebra.Expression> = [];
    const keep = (input: Algebra.Operation, expression: Algebra.Expression): Algebra.Operation => {
      kept.push(expression);
      return input;
    };
    const input = conjuncts(operation.expression).reduce(
      (acc, conjunct) =>
        Algebra.containsExists(conjunct)
          ? keep(acc, conjunct)
          : Option.getOrElse(push(conjunct, acc), () => keep(acc, conjunct)),
      operation.input,
    );
    return Array.isReadonlyArrayEmpty(kept) ? input : Algebra.filter(conjunction(kept), input);
  });

const positions = (triplePattern: Ast.TriplePattern): ReadonlyArray<Ast.TermPattern> => [
  triplePattern.subject,
  triplePattern.predicate,
  triplePattern.object,
];

const patternVariables = (triplePattern: Ast.TriplePattern): ReadonlyArray<string> => {
  const out: Array<string> = [];
  const go = (target: Ast.TermPattern | Term.Term): void => {
    if (Term.isVariable(target)) out.push(target.value);
    else if (Term.isTriple(target)) {
      go(target.subject);
      go(target.predicate);
      go(target.object);
    }
  };
  positions(triplePattern).forEach(go);
  return out;
};

/** A pattern term as a constant: `None` for a variable or a triple pattern with variables. */
const constant = (termPattern: Ast.TermPattern): Option.Option<Term.GroundTerm> => {
  if (Term.isVariable(termPattern)) return Option.none();
  if (Term.isTriple(termPattern)) {
    const vars = patternVariables({
      _tag: 'TriplePattern',
      subject: termPattern.subject,
      predicate: termPattern.predicate,
      object: termPattern.object,
    });
    return Array.isReadonlyArrayNonEmpty(vars) ? Option.none() : Option.some(termPattern);
  }
  return Option.some(termPattern);
};

/** Static selectivity heuristic when the store gives no estimates. */
const staticCost = (triplePattern: Ast.TriplePattern): number =>
  (Option.isNone(constant(triplePattern.subject)) ? 100 : 1) *
  (Option.isNone(constant(triplePattern.object)) ? 10 : 1) *
  (Option.isNone(constant(triplePattern.predicate)) ? 5 : 1);

const orderBgp = (
  patterns: ReadonlyArray<Ast.TriplePattern>,
  ctx: OptimizerContext,
): Effect.Effect<ReadonlyArray<Ast.TriplePattern>, Store.StoreError> =>
  Effect.gen(function* () {
    if (patterns.length < 2) return patterns;
    const estimate = ctx.store.estimate;
    const costs = yield* Effect.forEach(
      patterns,
      (pattern) =>
        estimate === undefined
          ? Effect.succeed(staticCost(pattern))
          : estimate({
              subject: Option.getOrUndefined(constant(pattern.subject)),
              predicate: Option.getOrUndefined(constant(pattern.predicate)),
              object: Option.getOrUndefined(constant(pattern.object)),
              graph: Predicate.isTagged(ctx.graph, 'NamedGraph')
                ? ctx.graph.graph
                : ctx.dataset.defaultGraph === 'default'
                  ? Term.defaultGraph
                  : undefined,
            }),
      { concurrency: 1 },
    );

    const remaining = Array.zip(patterns, costs).map(([triplePattern, cost]) => ({
      p: triplePattern,
      cost,
      vars: patternVariables(triplePattern),
    }));
    const bound = StringMap.emptySet();
    const out: Array<Ast.TriplePattern> = [];
    // Greedily picks the cheapest pattern, preferring those connected to the bound variables.
    while (Array.isArrayNonEmpty(remaining)) {
      const connected = remaining.some((result) => result.vars.some((value) => bound.has(value)));
      const scored = Array.map(remaining, (result, index) => {
        const isConnected = result.vars.some((value) => bound.has(value));
        const eligible = !(connected && !isConnected && bound.size > 0);
        const boundCount = result.vars.filter((value) => bound.has(value)).length;
        return { r: result, i: index, score: eligible ? result.cost / 10 ** boundCount : Infinity };
      });
      // The first with the lowest score (the first pattern if none is eligible).
      const best = scored.reduce((accumulated, second) =>
        second.score < accumulated.score ? second : accumulated,
      );
      remaining.splice(best.i, 1);
      out.push(best.r.p);
      best.r.vars.forEach((value) => bound.set(value, true));
    }
    return out;
  });

const orderBgps = (
  op: Algebra.Operation,
  ctx: OptimizerContext,
): Effect.Effect<Algebra.Operation, Store.StoreError> => {
  return Match.value(op).pipe(
    Match.tag('Bgp', (bgp): Effect.Effect<Algebra.Operation, Store.StoreError> =>
      Effect.map(orderBgp(bgp.patterns, ctx), (patterns) => Algebra.bgp(patterns)),
    ),
    Match.tag('Path', 'Values', (options) => Effect.succeed(options)),
    Match.tag('Graph', (graph) =>
      Effect.map(
        orderBgps(graph.input, {
          ...ctx,
          graph: Term.isNamedNode(graph.name)
            ? { _tag: 'NamedGraph', graph: graph.name }
            : ctx.graph,
        }),
        (input) => ({ ...graph, input }),
      ),
    ),
    Match.orElse((options) => {
      const children: Array<Algebra.Operation> = [];
      Algebra.mapChildren(options, (operation) => {
        children.push(operation);
        return operation;
      });
      return Effect.map(
        Effect.forEach(children, (child) => orderBgps(child, ctx), { concurrency: 1 }),
        (optimized) => {
          let index = 0;
          return Algebra.mapChildren(options, (operation) => optimized[index++] ?? operation);
        },
      );
    }),
  );
};

/**
 * Optimizes an algebra expression.
 *
 * @since 0.1.0
 * @category optimization
 */
export const optimize = (
  op: Algebra.Operation,
  ctx: OptimizerContext,
): Effect.Effect<Algebra.Operation, Store.StoreError> => orderBgps(pushFilters(op), ctx);

/**
 * Evaluation of SPARQL expressions over solution mappings: all operators and
 * functional forms (`&&`, `||`, `!`, `IN`, `IF`, `COALESCE`, `BOUND`,
 * `EXISTS`), the built-in functions of SPARQL 1.1 and 1.2, XSD casts and
 * extension functions, with SPARQL's error semantics.
 *
 * Also exports the effective boolean value, value equality / ordering and
 * the `ORDER BY` term ordering.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as DateTime from 'effect/DateTime';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Random from 'effect/Random';
import * as Result from 'effect/Result';
import * as Term from '../Term.ts';
import type * as Algebra from './Algebra.ts';
import type * as Ast from './Ast.ts';
import type { Bindings } from './Bindings.ts';
import * as Functions from './Functions.ts';
import * as V from './internal/values.ts';

/**
 * The context of expression evaluation.
 *
 * @since 0.1.0
 * @category models
 */
export interface Context extends Functions.FunctionContext {
  /** Extension functions by IRI. */
  readonly functions: Functions.Registry;
  /**
   * Evaluates an `EXISTS` pattern for a solution. The engine precomputes
   * these (pattern evaluation is effectful) before evaluating the
   * expression; without it `EXISTS` is an error.
   */
  readonly exists?: (e: Algebra.ExistsExpression, solution: Bindings) => boolean;
}

/**
 * Creates an evaluation context.
 *
 * @since 0.1.0
 * @category constructors
 */
export const makeContext = (options?: {
  readonly now?: Date;
  readonly baseIri?: string;
  readonly functions?: Functions.Registry;
  readonly random?: () => number;
}): Context => {
  const scopes = new WeakMap<Bindings, MutableHashMap.MutableHashMap<string, Term.BlankNode>>();
  let counter = 0;
  // A plain constructor, outside any Effect: the defaults are the default
  // `Random` service (`Math.random`) and the current time.
  const defaultRandom = Random.Random.defaultValue();
  const prefix = `e${Math.floor(defaultRandom.nextDoubleUnsafe() * 0xffffff).toString(36)}_`;
  return {
    now: options?.now ?? DateTime.toDateUtc(DateTime.nowUnsafe()),
    ...(options?.baseIri !== undefined && { baseIri: options.baseIri }),
    functions: options?.functions ?? Functions.registry({}),
    random: options?.random ?? (() => defaultRandom.nextDoubleUnsafe()),
    blankNode: (label, solution) => {
      if (label === undefined) return Term.blankNode(`${prefix}${counter++}`);
      const row = solution.origin ?? solution;
      let scope = scopes.get(row);
      if (scope === undefined) scopes.set(row, (scope = MutableHashMap.empty()));
      const existing = MutableHashMap.get(scope, label);
      if (Option.isSome(existing)) return existing.value;
      const node = Term.blankNode(`${prefix}${counter++}`);
      MutableHashMap.set(scope, label, node);
      return node;
    },
  };
};

/**
 * A term with its variables replaced by their bindings. Plain branches rather
 * than `Match`: it runs for every variable of every evaluated expression.
 */
const substitute = (term: Term.Term, solution: Bindings): Term.GroundTerm => {
  if (Term.isVariable(term))
    return solution.map.get(term.value) ?? V.fail(`Unbound variable ?${term.value}`);
  if (Term.isTriple(term)) {
    // Substitution keeps each position's kind for the ground terms a pattern can be bound to;
    // like the triple patterns it comes from, the result is not checked again.
    return Term.triple<any, any, any>(
      substitute(term.subject, solution),
      substitute(term.predicate, solution),
      substitute(term.object, solution),
    );
  }
  if (Term.isDefaultGraph(term)) return V.fail('Invalid term');
  return term;
};

/**
 * Evaluates an expression; throws `EvalFailure` on errors. Plain branches
 * rather than `Match`: it runs once per expression node per solution.
 *
 * @internal
 */
export const evaluateUnsafe = (
  expression: Algebra.Expression,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm => {
  if (Predicate.isTagged(expression, 'Operation')) return operation(expression, solution, ctx);
  if (Term.isVariable(expression) || Term.isTriple(expression))
    return substitute(expression, solution);
  if (Predicate.isTagged(expression, 'FunctionCall'))
    return functionCall(expression, solution, ctx);
  if (Predicate.isTagged(expression, 'Exists')) {
    if (ctx.exists === undefined) return V.fail('EXISTS is not supported here');
    const existsFlag = ctx.exists(expression, solution);
    return V.bool(expression.negated ? !existsFlag : existsFlag);
  }
  return expression;
};

const functionCall = (
  call: Algebra.FunctionCallExpression,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm => {
  const iri = call.function.value;
  const args = call.args.map((arg) => evaluateUnsafe(arg, solution, ctx));
  const extensionFunction = ctx.functions.get(iri);
  if (extensionFunction !== undefined) return extensionFunction(args, ctx);
  if (Functions.isCast(iri)) {
    const [arg, ...rest] = args;
    if (arg === undefined || Array.isReadonlyArrayNonEmpty(rest)) {
      return V.fail('Casts take one argument');
    }
    return Functions.cast(iri, arg);
  }
  return V.fail(`Unknown function <${iri}>`);
};

const ebvOf = (expression: Algebra.Expression, solution: Bindings, ctx: Context): boolean =>
  V.ebv(evaluateUnsafe(expression, solution, ctx));

const toError = (failure: V.EvalFailure): Functions.ExpressionError =>
  new Functions.ExpressionError({ message: failure.message });

const attempt = <A>(transform: () => A): A | V.EvalFailure =>
  Result.merge(V.catchEvalFailure(transform));

/** Argument `i` of an operation (the parser checked each operator's arity). */
const argAt = (
  operationExpression: Algebra.OperationExpression,
  index: number,
): Algebra.Expression =>
  operationExpression.args[index] ??
  V.fail(`${operationExpression.operator} is missing argument ${index + 1}`);

/** Evaluates argument `i` of an operation. */
const argOf = (
  operationExpression: Algebra.OperationExpression,
  index: number,
  solution: Bindings,
  ctx: Context,
) => evaluateUnsafe(argAt(operationExpression, index), solution, ctx);

const or = (
  operationExpression: Algebra.OperationExpression,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm => {
  const attemptResult = attempt(() => ebvOf(argAt(operationExpression, 0), solution, ctx));
  if (attemptResult === true) return V.TRUE;
  const ebvOfFlag = ebvOf(argAt(operationExpression, 1), solution, ctx);
  if (ebvOfFlag) return V.TRUE;
  if (attemptResult instanceof V.EvalFailure) throw attemptResult;
  return V.FALSE;
};

const and = (
  operationExpression: Algebra.OperationExpression,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm => {
  const attemptResult = attempt(() => ebvOf(argAt(operationExpression, 0), solution, ctx));
  if (attemptResult === false) return V.FALSE;
  const ebvOfFlag = ebvOf(argAt(operationExpression, 1), solution, ctx);
  if (!ebvOfFlag) return V.FALSE;
  if (attemptResult instanceof V.EvalFailure) throw attemptResult;
  return V.TRUE;
};

const order = (
  op: '<' | '>' | '<=' | '>=',
  operationExpression: Algebra.OperationExpression,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm => {
  const firstGroundTerm = argOf(operationExpression, 0, solution, ctx);
  const secondGroundTerm = argOf(operationExpression, 1, solution, ctx);
  if (!Term.isLiteral(firstGroundTerm) || !Term.isLiteral(secondGroundTerm))
    return V.fail('Cannot order non-literals');
  const compareLiteralsValue = V.compareLiterals(firstGroundTerm, secondGroundTerm);
  if (Number.isNaN(compareLiteralsValue)) return V.FALSE;
  return V.bool(
    op === '<'
      ? compareLiteralsValue < 0
      : op === '>'
        ? compareLiteralsValue > 0
        : op === '<='
          ? compareLiteralsValue <= 0
          : compareLiteralsValue >= 0,
  );
};

const isIn = (
  operationExpression: Algebra.OperationExpression,
  solution: Bindings,
  ctx: Context,
  negated: boolean,
): Term.GroundTerm => {
  const value = argOf(operationExpression, 0, solution, ctx);
  let failure = Option.none<V.EvalFailure>();
  const found = operationExpression.args.some((arg, index) => {
    if (index === 0) return false;
    const attemptResult = attempt(() => V.equals(value, evaluateUnsafe(arg, solution, ctx)));
    if (attemptResult instanceof V.EvalFailure) failure = Option.some(attemptResult);
    return attemptResult === true;
  });
  if (found) return V.bool(!negated);
  if (Option.isSome(failure)) throw failure.value;
  return V.bool(negated);
};

const coalesce = (
  operationExpression: Algebra.OperationExpression,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm => {
  let value = Option.none<Term.GroundTerm>();
  operationExpression.args.some((arg) => {
    const attemptResult = attempt(() => evaluateUnsafe(arg, solution, ctx));
    if (attemptResult instanceof V.EvalFailure) return false;
    value = Option.some(attemptResult);
    return true;
  });
  return Option.isSome(value) ? value.value : V.fail('COALESCE: no argument could be evaluated');
};

const builtIn = (
  op: Ast.BuiltInName,
  operationExpression: Algebra.OperationExpression,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm => {
  const builtInsEntry = Functions.builtIns[op];
  if (builtInsEntry === undefined) return V.fail(`Unsupported operator ${op}`);
  const values = operationExpression.args.map((arg) => evaluateUnsafe(arg, solution, ctx));
  return builtInsEntry(values, ctx, solution);
};

/**
 * Evaluates an operation, by operator. Plain branches rather than `Match`:
 * it runs once per operation per solution.
 */
const operation = (
  operationExpression: Algebra.OperationExpression,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm => {
  const op = operationExpression.operator;
  if (op === '||') return or(operationExpression, solution, ctx);
  if (op === '&&') return and(operationExpression, solution, ctx);
  if (op === '=')
    return V.bool(
      V.equals(
        argOf(operationExpression, 0, solution, ctx),
        argOf(operationExpression, 1, solution, ctx),
      ),
    );
  if (op === '!=') {
    return V.bool(
      !V.equals(
        argOf(operationExpression, 0, solution, ctx),
        argOf(operationExpression, 1, solution, ctx),
      ),
    );
  }
  if (op === '<' || op === '>' || op === '<=' || op === '>=')
    return order(op, operationExpression, solution, ctx);
  if (op === '!') return V.bool(!ebvOf(argAt(operationExpression, 0), solution, ctx));
  if (op === '+' || op === '-' || op === '*' || op === '/') {
    return V.arithmetic(
      op,
      argOf(operationExpression, 0, solution, ctx),
      argOf(operationExpression, 1, solution, ctx),
    );
  }
  if (op === 'UPLUS') {
    const groundTerm = argOf(operationExpression, 0, solution, ctx);
    return V.isNumeric(groundTerm) ? groundTerm : V.fail('Unary plus of a non-numeric');
  }
  if (op === 'UMINUS') return V.negate(argOf(operationExpression, 0, solution, ctx));
  if (op === 'IN' || op === 'NOT IN')
    return isIn(operationExpression, solution, ctx, op === 'NOT IN');
  if (op === 'BOUND') {
    const arg = operationExpression.args[0];
    return V.bool(Term.isVariable(arg) && solution.map.has(arg.value));
  }
  if (op === 'IF') {
    return ebvOf(argAt(operationExpression, 0), solution, ctx)
      ? argOf(operationExpression, 1, solution, ctx)
      : argOf(operationExpression, 2, solution, ctx);
  }
  if (op === 'COALESCE') return coalesce(operationExpression, solution, ctx);
  return builtIn(op, operationExpression, solution, ctx);
};

/**
 * Evaluates an expression against a solution.
 *
 * @since 0.1.0
 * @category evaluation
 */
export const evaluate = (
  expression: Algebra.Expression,
  solution: Bindings,
  context: Context,
): Result.Result<Term.GroundTerm, Functions.ExpressionError> =>
  Result.mapError(
    V.catchEvalFailure(() => evaluateUnsafe(expression, solution, context)),
    toError,
  );

/**
 * Evaluates an expression, returning `undefined` on errors.
 *
 * @since 0.1.0
 * @category evaluation
 */
export const evaluateOrUndefined = (
  expression: Algebra.Expression,
  solution: Bindings,
  context: Context,
): Term.GroundTerm | undefined =>
  Result.getOrUndefined(V.catchEvalFailure(() => evaluateUnsafe(expression, solution, context)));

/**
 * Evaluates a filter condition: the effective boolean value of the
 * expression, with errors counting as `false`.
 *
 * @since 0.1.0
 * @category evaluation
 */
export const test = (
  expression: Algebra.Expression,
  solution: Bindings,
  context: Context,
): boolean =>
  Result.getOrElse(
    V.catchEvalFailure(() => V.ebv(evaluateUnsafe(expression, solution, context))),
    () => false,
  );

/**
 * The effective boolean value of a term (SPARQL 1.1 §17.2.2).
 *
 * @since 0.1.0
 * @category evaluation
 */
export const effectiveBooleanValue = (
  term: Term.GroundTerm,
): Result.Result<boolean, Functions.ExpressionError> =>
  Result.mapError(
    V.catchEvalFailure(() => V.ebv(term)),
    toError,
  );

/**
 * Value equality (the `=` operator). Fails for incomparable literals.
 *
 * @since 0.1.0
 * @category evaluation
 */
export const equals = (
  left: Term.GroundTerm,
  right: Term.GroundTerm,
): Result.Result<boolean, Functions.ExpressionError> =>
  Result.mapError(
    V.catchEvalFailure(() => V.equals(left, right)),
    toError,
  );

/**
 * The total order on (possibly unbound) terms used by `ORDER BY`: unbound <
 * blank nodes < IRIs < literals < triple terms.
 *
 * @since 0.1.0
 * @category ordering
 */
export const compare = (
  left: Term.GroundTerm | undefined,
  right: Term.GroundTerm | undefined,
): number => V.orderCompare(Option.fromUndefinedOr(left), Option.fromUndefinedOr(right));

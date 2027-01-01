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
import * as StringMap from './internal/stringMap.ts';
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

const order = (op: '<' | '>' | '<=' | '>=', left: Term.GroundTerm, right: Term.GroundTerm) => {
  if (!Term.isLiteral(left) || !Term.isLiteral(right)) return V.fail('Cannot order non-literals');
  const compared = V.compareOperands(left, right);
  if (Number.isNaN(compared)) return V.FALSE;
  return V.bool(
    op === '<'
      ? compared < 0
      : op === '>'
        ? compared > 0
        : op === '<='
          ? compared <= 0
          : compared >= 0,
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

/** The operators that may have a value when one of their arguments has none. */
type LenientOperator = '||' | '&&' | 'IN' | 'NOT IN' | 'BOUND' | 'IF' | 'COALESCE';
type StrictOperator = Exclude<Ast.Operator, LenientOperator>;
type BinaryOperator = '=' | '!=' | '<' | '>' | '<=' | '>=' | '+' | '-' | '*' | '/';

const isLenient = (op: Ast.Operator): op is LenientOperator =>
  op === '||' ||
  op === '&&' ||
  op === 'IN' ||
  op === 'NOT IN' ||
  op === 'BOUND' ||
  op === 'IF' ||
  op === 'COALESCE';

const BINARY = StringMap.setOf(['=', '!=', '<', '>', '<=', '>=', '+', '-', '*', '/']);

const isBinary = (op: StrictOperator): op is BinaryOperator => BINARY.has(op);

/** The operators with two operands, both of which must have a value. */
const binary = (
  op: BinaryOperator,
  left: Term.GroundTerm,
  right: Term.GroundTerm,
): Term.GroundTerm => {
  if (op === '=') return V.bool(V.equals(left, right));
  if (op === '!=') return V.bool(!V.equals(left, right));
  if (op === '<' || op === '>' || op === '<=' || op === '>=') return order(op, left, right);
  return V.arithmetic(op, left, right);
};

/**
 * Applies an operator to the values of all its arguments. Plain branches rather than `Match`: it
 * runs once per operation per solution.
 */
const apply = (
  op: StrictOperator,
  values: ReadonlyArray<Term.GroundTerm>,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm => {
  if (isBinary(op)) {
    const [left, right] = values;
    if (left === undefined || right === undefined) return V.fail(`${op} is missing an argument`);
    return binary(op, left, right);
  }
  if (op === '!' || op === 'UPLUS' || op === 'UMINUS') {
    const [operand] = values;
    if (operand === undefined) return V.fail(`${op} is missing an argument`);
    if (op === '!') return V.bool(!V.ebv(operand));
    if (op === 'UMINUS') return V.negate(operand);
    return V.isNumeric(operand) ? operand : V.fail('Unary plus of a non-numeric');
  }
  const builtInsEntry = Functions.builtIns[op];
  if (builtInsEntry === undefined) return V.fail(`Unsupported operator ${op}`);
  return builtInsEntry(values, ctx, solution);
};

/** Evaluates an operator that may have a value when one of its arguments has none. */
const lenient = (
  op: LenientOperator,
  operationExpression: Algebra.OperationExpression,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm => {
  if (op === '||') return or(operationExpression, solution, ctx);
  if (op === '&&') return and(operationExpression, solution, ctx);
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
  return coalesce(operationExpression, solution, ctx);
};

const operation = (
  operationExpression: Algebra.OperationExpression,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm => {
  const op = operationExpression.operator;
  if (isLenient(op)) return lenient(op, operationExpression, solution, ctx);
  const values = operationExpression.args.map((arg) => evaluateUnsafe(arg, solution, ctx));
  return apply(op, values, solution, ctx);
};

/**
 * `evaluateUnsafe`, but `undefined` for the errors a filter meets in most solutions it rejects: an
 * unbound variable, and the language or datatype of an IRI. Throwing costs more than all the rest.
 */
const evaluateSoft = (
  expression: Algebra.Expression,
  solution: Bindings,
  ctx: Context,
): Term.GroundTerm | undefined => {
  if (Term.isVariable(expression)) return solution.map.get(expression.value);
  if (!Predicate.isTagged(expression, 'Operation'))
    return evaluateUnsafe(expression, solution, ctx);
  const op = expression.operator;
  if (isLenient(op)) return lenient(op, expression, solution, ctx);
  const values: Array<Term.GroundTerm> = [];
  const isComplete = expression.args.every((arg) => {
    const value = evaluateSoft(arg, solution, ctx);
    if (value === undefined) return false;
    values.push(value);
    return true;
  });
  if (!isComplete) return undefined;
  if ((op === 'LANG' || op === 'DATATYPE') && !Term.isLiteral(values[0])) return undefined;
  return apply(op, values, solution, ctx);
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
  // Most aggregates, groups and orders are by a variable
  Term.isVariable(expression)
    ? solution.map.get(expression.value)
    : Result.getOrUndefined(V.catchEvalFailure(() => evaluateSoft(expression, solution, context)));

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
    V.catchEvalFailure(() => {
      const value = evaluateSoft(expression, solution, context);
      return value !== undefined && V.ebv(value);
    }),
    () => false,
  );

/**
 * `test` for many solutions, quicker for a comparison of a variable with an integer.
 *
 * @internal
 */
export const tester = (
  expression: Algebra.Expression,
  context: Context,
): ((solution: Bindings) => boolean) => {
  const slow = (solution: Bindings) => test(expression, solution, context);
  if (!Predicate.isTagged(expression, 'Operation')) return slow;
  const { args, operator } = expression;
  const [variable, limit] = args;
  if (!Term.isVariable(variable) || !Term.isLiteral(limit) || !V.isShortInteger(limit)) return slow;
  const compare = COMPARISONS[operator];
  if (compare === undefined) return slow;
  const right = Number(limit.value);
  return (solution) => {
    const term = solution.map.get(variable.value);
    return Term.isLiteral(term) && V.isShortInteger(term)
      ? compare(Number(term.value), right)
      : slow(solution);
  };
};

const COMPARISONS: Readonly<
  Partial<Record<Algebra.OperationExpression['operator'], (left: number, right: number) => boolean>>
> = {
  '<': (left, right) => left < right,
  '>': (left, right) => left > right,
  '<=': (left, right) => left <= right,
  '>=': (left, right) => left >= right,
  '=': (left, right) => left === right,
  '!=': (left, right) => left !== right,
};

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

/**
 * A small library of N3 builtins (`math:`, `string:`, `list:`, `log:`).
 *
 * A builtin receives its subject and object with the current bindings
 * applied and returns the extended bindings for each solution, or
 * `undefined` when it cannot be evaluated yet (an input is still unbound).
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Regex from '../../internal/regex.ts';
import * as Term from '../../Term.ts';
import { xsd } from '../../Vocab.ts';
import * as Xsd from '../../Xsd.ts';
import * as Model from '../Model.ts';
import { list, log, math, string } from '../Vocab.ts';
import * as Guards from './guards.ts';

/** @internal */
export type Bindings = ReadonlyMap<string, Model.N3Term>;

/** @internal */
export interface Context {
  readonly unify: (pattern: Model.N3Term, term: Model.N3Term, b: Bindings) => Array<Bindings>;
  /** Solves `goals` against the statements of `scope`. */
  readonly query: (
    scope: Model.Formula,
    goals: ReadonlyArray<Model.Statement>,
    b: Bindings,
    builtins: boolean,
  ) => Array<Bindings>;
  /** The formula of the document being reasoned over (the default scope). */
  readonly document: () => Model.Formula;
  /** The deductive closure of a formula (for `log:conclusion`). */
  readonly conclusion: (formula: Model.Formula) => Model.Formula;
}

/**
 * The solutions of a builtin, or `None` when it cannot be evaluated yet (an
 * input is still unbound).
 *
 * @internal
 */
export type Answer = Option.Option<Array<Bindings>>;

/** @internal */
export type Builtin = (
  subject: Model.N3Term,
  object: Model.N3Term,
  b: Bindings,
  ctx: Context,
) => Answer;

const notReady: Answer = Option.none();

/** The builtin's solutions. */
const solutions = (bs: Array<Bindings>): Answer => Option.some(bs);

/** No solutions once `n3Term` is ground, not ready while it is not. */
const noneOnceReady = (n3Term: Model.N3Term): Answer => (ready(n3Term) ? solutions([]) : notReady);

const TRUE = Term.literal('true', xsd.boolean);

/** Whether a term contains no variables (blank nodes count as ground). */
const ground = (n3Term: Model.N3Term): boolean => Model.isGround(n3Term);

// -----------------------------------------------------------------------------
// Numbers
// -----------------------------------------------------------------------------

type Num =
  | { readonly kind: 'integer'; readonly value: bigint }
  | { readonly kind: 'decimal' | 'double'; readonly value: number };

const NUMERIC = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

const toNum = (n3Term: Model.N3Term): Option.Option<Num> => {
  if (!Guards.isLiteral(n3Term)) return Option.none();
  const trimText = n3Term.value.trim();
  const dt = n3Term.datatype.value;
  if ((dt === xsd.double.value || dt === xsd.float.value) && /^(?:[+-]?INF|NaN)$/.test(trimText)) {
    return Option.some({
      kind: 'double',
      value: trimText === 'NaN' ? NaN : trimText.startsWith('-') ? -Infinity : Infinity,
    });
  }
  if (!NUMERIC.test(trimText)) return Option.none();
  if (Xsd.isIntegerDatatype(dt) || (dt === Term.XSD_STRING && /^[+-]?\d+$/.test(trimText))) {
    return Option.some({ kind: 'integer', value: BigInt(trimText) });
  }
  if (dt === xsd.double.value || dt === xsd.float.value || /[eE]/.test(trimText)) {
    return Option.some({ kind: 'double', value: Number(trimText) });
  }
  if (dt === xsd.decimal.value || dt === Term.XSD_STRING) {
    return Option.some({ kind: 'decimal', value: Number(trimText) });
  }
  return Option.none();
};

const asNumber = (num: Num): number => (num.kind === 'integer' ? Number(num.value) : num.value);

/** The literal of an arithmetic result. */
const fromNum = (num: Num): Term.Literal => {
  if (num.kind === 'integer') return Term.literal(num.value.toString(), xsd.integer);
  if (num.kind === 'double') return Term.literal(Xsd.canonicalDouble(num.value), xsd.double);
  const stringText = String(Number(num.value.toPrecision(15)));
  return Number.isFinite(num.value) && !/e/i.test(stringText)
    ? Term.literal(stringText.includes('.') ? stringText : `${stringText}.0`, xsd.decimal)
    : Term.literal(Xsd.canonicalDouble(num.value), xsd.double);
};

const numEquals = (left: Num, right: Num): boolean => {
  if (left.kind === 'integer' && right.kind === 'integer') return left.value === right.value;
  const xValue = asNumber(left);
  const yValue = asNumber(right);
  if (xValue === yValue) return true;
  if (!Number.isFinite(xValue) || !Number.isFinite(yValue)) return false;
  return Math.abs(xValue - yValue) <= 1e-12 * Math.max(Math.abs(xValue), Math.abs(yValue));
};

const resultKind = (ns: ReadonlyArray<Num>): Num['kind'] =>
  ns.some((num) => num.kind === 'double')
    ? 'double'
    : ns.some((num) => num.kind === 'decimal')
      ? 'decimal'
      : 'integer';

const numbersOf = (n3Term: Model.N3Term): Option.Option<Array<Num>> =>
  Model.isCollection(n3Term) ? Option.all(n3Term.items.map(toNum)) : Option.none();

/** Unifies the object with a computed value (or checks it). */
const output = (
  object: Model.N3Term,
  value: Option.Option<Model.N3Term>,
  bindings: Bindings,
  ctx: Context,
): Answer => {
  if (Option.isNone(value)) return solutions([]);
  if (ground(object)) {
    const on = toNum(object);
    const vn = toNum(value.value);
    if (Option.isSome(on) && Option.isSome(vn)) {
      return solutions(numEquals(on.value, vn.value) ? [bindings] : []);
    }
  }
  return solutions(ctx.unify(object, value.value, bindings));
};

const ready = (n3Term: Model.N3Term): boolean => ground(n3Term);

const listFunction =
  (transform: (ns: Array<Num>) => Option.Option<Num>, arity = -1): Builtin =>
  (firstN3Term, secondN3Term, bindings, ctx) => {
    if (!ready(firstN3Term)) return notReady;
    const ns = numbersOf(firstN3Term);
    if (Option.isNone(ns) || (arity >= 0 && ns.value.length !== arity)) return solutions([]);
    const option = transform(ns.value);
    return Option.isNone(option)
      ? solutions([])
      : output(secondN3Term, Option.some(fromNum(option.value)), bindings, ctx);
  };

const unaryFunction =
  (transform: (n: Num) => Num, inverse?: (n: Num) => Num): Builtin =>
  (firstN3Term, secondN3Term, bindings, ctx) => {
    if (!ready(firstN3Term)) {
      if (inverse === undefined || !ready(secondN3Term)) return notReady;
      const option = toNum(secondN3Term);
      return solutions(
        Option.isNone(option)
          ? []
          : ctx.unify(firstN3Term, fromNum(inverse(option.value)), bindings),
      );
    }
    const num = toNum(firstN3Term);
    return Option.isNone(num)
      ? solutions([])
      : output(secondN3Term, Option.some(fromNum(transform(num.value))), bindings, ctx);
  };

const real =
  (transform: (x: number) => number) =>
  (num: Num): Num => ({ kind: 'double', value: transform(asNumber(num)) });

const comparison =
  (test: (c: number) => boolean): Builtin =>
  (firstN3Term, secondN3Term, bindings) => {
    if (!ready(firstN3Term) || !ready(secondN3Term)) return notReady;
    const xs = toNum(firstN3Term);
    const ys = toNum(secondN3Term);
    if (Option.isNone(xs) || Option.isNone(ys)) return solutions([]);
    const firstValue = xs.value;
    const secondValue = ys.value;
    // NaN is unordered: only `notEqualTo` holds.
    const currentNaN =
      Number.isNaN(asNumber(firstValue)) || Number.isNaN(asNumber(secondValue))
        ? NaN
        : numEquals(firstValue, secondValue)
          ? 0
          : asNumber(firstValue) < asNumber(secondValue)
            ? -1
            : 1;
    return solutions(test(currentNaN) ? [bindings] : []);
  };

/** Folds the numbers as integers when they all are, else as reals. */
const fold =
  (
    int: (a: bigint, n: bigint) => bigint,
    int0: bigint,
    float: (a: number, n: number) => number,
    float0: number,
  ) =>
  (ns: Array<Num>): Option.Option<Num> => {
    const kind = resultKind(ns);
    // `kind === 'integer'` means every value is a `bigint`.
    return Option.some(
      kind === 'integer'
        ? {
            kind,
            value: ns.reduce(
              (total, num) => (num.kind === 'integer' ? int(total, num.value) : total),
              int0,
            ),
          }
        : { kind, value: ns.reduce((total, num) => float(total, asNumber(num)), float0) },
    );
  };

const sum = fold(
  (amount, count) => amount + count,
  0n,
  (amount, count) => amount + count,
  0,
);

const product = fold(
  (amount, count) => amount * count,
  1n,
  (amount, count) => amount * count,
  1,
);

const noInteger = (): Option.Option<bigint> => Option.none();

const binary =
  (
    int: (a: bigint, b: bigint) => Option.Option<bigint>,
    float: (a: number, b: number) => number,
    forceReal = false,
  ) =>
  (ns: Array<Num>): Option.Option<Num> => {
    // `binary` is only used as `listFunction(binary(…), 2)`, which passes exactly two numbers.
    const [firstNum, secondNum] = ns;
    if (firstNum === undefined || secondNum === undefined) return Option.none();
    const kind = resultKind(ns);
    let outKind: Num['kind'] = kind === 'integer' ? 'decimal' : kind;
    if (firstNum.kind === 'integer' && secondNum.kind === 'integer' && !forceReal) {
      const option = int(firstNum.value, secondNum.value);
      if (Option.isSome(option)) return Option.some({ kind: 'integer', value: option.value });
      outKind = 'double';
    }
    const floatValue = float(asNumber(firstNum), asNumber(secondNum));
    if (outKind !== 'double' && !Number.isFinite(floatValue)) return Option.none();
    return Option.some({ kind: outKind, value: floatValue });
  };

const mathBuiltins = {
  sum: listFunction(sum),
  product: listFunction(product),
  difference: listFunction(
    binary(
      (left, right) => Option.some(left - right),
      (left, right) => left - right,
    ),
    2,
  ),
  quotient: listFunction(
    binary(noInteger, (left, right) => left / right, true),
    2,
  ),
  integerQuotient: listFunction((ns) => {
    // `listFunction(f, 2)` only calls `f` with two numbers.
    const [first, second] = ns.map(asNumber);
    return first === undefined || second === undefined || second === 0
      ? Option.none()
      : Option.some({ kind: 'integer', value: BigInt(Math.trunc(first / second)) });
  }, 2),
  remainder: listFunction((ns) => {
    // `listFunction(f, 2)` only calls `f` with two numbers.
    const [firstNum, secondNum] = ns;
    if (firstNum?.kind !== 'integer' || secondNum?.kind !== 'integer' || secondNum.value === 0n)
      return Option.none();
    // The result has the sign of the divisor (floored division).
    return Option.some({
      kind: 'integer',
      value: ((firstNum.value % secondNum.value) + secondNum.value) % secondNum.value,
    });
  }, 2),
  exponentiation: listFunction(
    binary(
      (left, right) => (right >= 0n ? Option.some(left ** right) : Option.none()),
      (left, right) => left ** right,
    ),
    2,
  ),
  negation: unaryFunction(
    (num) =>
      num.kind === 'integer'
        ? { kind: num.kind, value: -num.value }
        : { kind: num.kind, value: -num.value },
    (num) =>
      num.kind === 'integer'
        ? { kind: num.kind, value: -num.value }
        : { kind: num.kind, value: -num.value },
  ),
  absoluteValue: unaryFunction((num) =>
    num.kind === 'integer'
      ? { kind: num.kind, value: num.value < 0n ? -num.value : num.value }
      : { kind: num.kind, value: Math.abs(num.value) },
  ),
  rounded: unaryFunction((num) =>
    num.kind === 'integer' ? num : { kind: num.kind, value: Math.round(num.value) },
  ),
  floor: unaryFunction((num) => ({ kind: 'integer', value: BigInt(Math.floor(asNumber(num))) })),
  ceiling: unaryFunction((num) => ({ kind: 'integer', value: BigInt(Math.ceil(asNumber(num))) })),
  sin: unaryFunction(real(Math.sin), real(Math.asin)),
  cos: unaryFunction(real(Math.cos), real(Math.acos)),
  tan: unaryFunction(real(Math.tan), real(Math.atan)),
  asin: unaryFunction(real(Math.asin), real(Math.sin)),
  acos: unaryFunction(real(Math.acos), real(Math.cos)),
  atan: unaryFunction(real(Math.atan), real(Math.tan)),
  sinh: unaryFunction(real(Math.sinh), real(Math.asinh)),
  cosh: unaryFunction(real(Math.cosh)),
  tanh: unaryFunction(real(Math.tanh), real(Math.atanh)),
  degrees: unaryFunction(
    real((xValue) => (xValue * 180) / Math.PI),
    real((xValue) => (xValue * Math.PI) / 180),
  ),
  greaterThan: comparison((code) => code > 0),
  lessThan: comparison((code) => code < 0),
  notGreaterThan: comparison((code) => code <= 0),
  notLessThan: comparison((code) => code >= 0),
  equalTo: comparison((code) => code === 0),
  notEqualTo: comparison((code) => !(code === 0)),
} satisfies Record.ReadonlyRecord<string, Builtin>;

// -----------------------------------------------------------------------------
// Strings
// -----------------------------------------------------------------------------

/** The XPath string value of a literal (numbers and booleans in canonical form). */
const literalString = (literal: Term.Literal): string => {
  const dt = literal.datatype.value;
  if (dt === xsd.boolean.value)
    return literal.value === '1' || literal.value === 'true' ? 'true' : 'false';
  if (dt !== Term.XSD_STRING && Xsd.isNumericDatatype(dt)) {
    const num = toNum(literal);
    if (Option.isSome(num)) {
      const value = num.value;
      if (value.kind === 'integer') return value.value.toString();
      if (Number.isNaN(value.value)) return 'NaN';
      if (!Number.isFinite(value.value)) return value.value > 0 ? 'INF' : '-INF';
      return String(value.value);
    }
  }
  return literal.value;
};

/** The XPath string value of a term: of a literal or an IRI. */
const str = (n3Term: Model.N3Term): Option.Option<string> =>
  Guards.isLiteral(n3Term)
    ? Option.some(literalString(n3Term))
    : Guards.isNamedNode(n3Term)
      ? Option.some(n3Term.value)
      : Option.none();

const stringTest =
  (test: (a: string, b: string) => boolean): Builtin =>
  (firstN3Term, secondN3Term, bindings) => {
    if (!ready(firstN3Term) || !ready(secondN3Term)) return notReady;
    const firstOption = str(firstN3Term);
    const secondOption = str(secondN3Term);
    return solutions(
      Option.isSome(firstOption) &&
        Option.isSome(secondOption) &&
        test(firstOption.value, secondOption.value)
        ? [bindings]
        : [],
    );
  };

const stringsOf = (n3Term: Model.N3Term): Option.Option<Array<string>> =>
  Model.isCollection(n3Term) ? Option.all(n3Term.items.map(str)) : Option.none();

const stringFunction =
  (transform: (args: Array<string>) => Option.Option<string>): Builtin =>
  (firstN3Term, secondN3Term, bindings, ctx) => {
    if (!ready(firstN3Term)) return notReady;
    const option = Option.flatMap(stringsOf(firstN3Term), transform);
    return solutions(
      Option.isNone(option) ? [] : ctx.unify(secondN3Term, Term.literal(option.value), bindings),
    );
  };

const regex = (pattern: string): Option.Option<Regex.Regex> =>
  Result.getSuccess(Regex.compileCached(pattern, 'ecma'));

const stringBuiltins = {
  concatenation: stringFunction((args) => Option.some(args.join(''))),
  contains: stringTest((left, right) => left.includes(right)),
  containsIgnoringCase: stringTest((left, right) =>
    left.toLowerCase().includes(right.toLowerCase()),
  ),
  startsWith: stringTest((left, right) => left.startsWith(right)),
  endsWith: stringTest((left, right) => left.endsWith(right)),
  equalIgnoringCase: stringTest((left, right) => left.toLowerCase() === right.toLowerCase()),
  notEqualIgnoringCase: stringTest((left, right) => left.toLowerCase() !== right.toLowerCase()),
  greaterThan: stringTest((left, right) => left > right),
  lessThan: stringTest((left, right) => left < right),
  notGreaterThan: stringTest((left, right) => left <= right),
  notLessThan: stringTest((left, right) => left >= right),
  matches: stringTest((left, right) => Option.exists(regex(right), (re) => Regex.test(re, left))),
  notMatches: stringTest(
    (left, right) =>
      !Option.match(regex(right), { onNone: () => true, onSome: (re) => Regex.test(re, left) }),
  ),
  replace: stringFunction(([text, path, raw]) => {
    if (text === undefined || path === undefined || raw === undefined) return Option.none();
    const template = raw.replace(/\\(\d)/g, '$$$1');
    return Option.flatMap(regex(path), (re) =>
      Regex.replaceAll(re, text, (captures) => Regex.expand(re, template, text, captures)),
    );
  }),
  scrape: stringFunction(([text, path]) => {
    if (text === undefined || path === undefined) return Option.none();
    return Option.flatMap(regex(path), (re) =>
      Option.flatMap(Regex.first(re, text), (captures) => Regex.group(text, captures, 1)),
    );
  }),
  format: stringFunction(([fmt, ...args]) => {
    if (fmt === undefined) return Option.none();
    let index = 0;
    return Option.some(fmt.replace(/%s/g, () => args[index++] ?? ''));
  }),
} satisfies Record.ReadonlyRecord<string, Builtin>;

// -----------------------------------------------------------------------------
// Lists
// -----------------------------------------------------------------------------

/** The two items of a two-item collection. */
const pairOf = (n3Term: Model.N3Term): Option.Option<readonly [Model.N3Term, Model.N3Term]> => {
  if (!Model.isCollection(n3Term)) return Option.none();
  const [firstN3Term, secondN3Term] = n3Term.items;
  return n3Term.items.length === 2 && firstN3Term !== undefined && secondN3Term !== undefined
    ? Option.some([firstN3Term, secondN3Term])
    : Option.none();
};

/** The three items of a three-item collection. */
const tripleOf = (
  n3Term: Model.N3Term,
): Option.Option<readonly [Model.N3Term, Model.N3Term, Model.N3Term]> => {
  if (!Model.isCollection(n3Term)) return Option.none();
  const [firstN3Term, secondN3Term, thirdN3Term] = n3Term.items;
  return n3Term.items.length === 3 &&
    firstN3Term !== undefined &&
    secondN3Term !== undefined &&
    thirdN3Term !== undefined
    ? Option.some([firstN3Term, secondN3Term, thirdN3Term])
    : Option.none();
};

const noSolutions = (): Array<Bindings> => [];

const integerLiteral = (count: number): Term.Literal => Term.literal(String(count), xsd.integer);

const listBuiltins = {
  in: (firstN3Term, secondN3Term, bindings, ctx) => {
    if (!Model.isCollection(secondN3Term)) return noneOnceReady(secondN3Term);
    return solutions(secondN3Term.items.flatMap((item) => ctx.unify(firstN3Term, item, bindings)));
  },
  member: (firstN3Term, secondN3Term, bindings, ctx) => {
    if (!Model.isCollection(firstN3Term)) return noneOnceReady(firstN3Term);
    return solutions(firstN3Term.items.flatMap((item) => ctx.unify(secondN3Term, item, bindings)));
  },
  length: (firstN3Term, secondN3Term, bindings, ctx) =>
    !Model.isCollection(firstN3Term)
      ? noneOnceReady(firstN3Term)
      : output(secondN3Term, Option.some(integerLiteral(firstN3Term.items.length)), bindings, ctx),
  first: (firstN3Term, secondN3Term, bindings, ctx) =>
    !Model.isCollection(firstN3Term)
      ? noneOnceReady(firstN3Term)
      : output(secondN3Term, Option.fromUndefinedOr(firstN3Term.items[0]), bindings, ctx),
  last: (firstN3Term, secondN3Term, bindings, ctx) =>
    !Model.isCollection(firstN3Term)
      ? noneOnceReady(firstN3Term)
      : output(secondN3Term, Option.fromUndefinedOr(firstN3Term.items.at(-1)), bindings, ctx),
  rest: (firstN3Term, secondN3Term, bindings, ctx) =>
    !Model.isCollection(firstN3Term) || Array.isReadonlyArrayEmpty(firstN3Term.items)
      ? noneOnceReady(firstN3Term)
      : solutions(
          ctx.unify(secondN3Term, new Model.Collection(firstN3Term.items.slice(1)), bindings),
        ),
  append: (firstN3Term, secondN3Term, bindings, ctx) => {
    if (!ready(firstN3Term)) return notReady;
    if (!Model.isCollection(firstN3Term) || !firstN3Term.items.every(Model.isCollection))
      return solutions([]);
    return solutions(
      ctx.unify(
        secondN3Term,
        new Model.Collection(
          firstN3Term.items.flatMap((item) => (Model.isCollection(item) ? item.items : [])),
        ),
        bindings,
      ),
    );
  },
  iterate: (firstN3Term, secondN3Term, bindings, ctx) => {
    if (!Model.isCollection(firstN3Term)) return noneOnceReady(firstN3Term);
    return solutions(
      firstN3Term.items.flatMap((item, index) =>
        ctx.unify(secondN3Term, new Model.Collection([integerLiteral(index), item]), bindings),
      ),
    );
  },
  memberAt: (firstN3Term, secondN3Term, bindings, ctx) => {
    if (!ready(firstN3Term)) return notReady;
    const found = Option.flatMap(pairOf(firstN3Term), ([n3Term, idx]) =>
      Model.isCollection(n3Term)
        ? Option.map(toNum(idx), (num) => Option.fromUndefinedOr(n3Term.items[asNumber(num)]))
        : Option.none(),
    );
    return Option.isNone(found) ? solutions([]) : output(secondN3Term, found.value, bindings, ctx);
  },
  remove: (firstN3Term, secondN3Term, bindings, ctx) => {
    if (!ready(firstN3Term)) return notReady;
    return solutions(
      Option.match(pairOf(firstN3Term), {
        onNone: noSolutions,
        onSome: ([n3Term, item]) =>
          Model.isCollection(n3Term)
            ? ctx.unify(
                secondN3Term,
                new Model.Collection(n3Term.items.filter((value) => value.key !== item.key)),
                bindings,
              )
            : [],
      }),
    );
  },
} satisfies Record.ReadonlyRecord<string, Builtin>;

// -----------------------------------------------------------------------------
// Log
// -----------------------------------------------------------------------------

const scopeOf = (n3Term: Model.N3Term, ctx: Context): Option.Option<Model.Formula> =>
  Model.isFormula(n3Term)
    ? Option.some(n3Term)
    : Guards.isLiteral(n3Term) && n3Term.key === TRUE.key
      ? Option.some(Model.emptyFormula)
      : Guards.isBlankNode(n3Term)
        ? Option.some(ctx.document())
        : Option.none();

const noGoals: ReadonlyArray<Model.Statement> = [];

const goalsOf = (n3Term: Model.N3Term): Option.Option<ReadonlyArray<Model.Statement>> =>
  Model.isFormula(n3Term)
    ? Option.some(n3Term.statements)
    : n3Term.key === TRUE.key
      ? Option.some(noGoals)
      : Option.none();

/**
 * `log:includes` / `log:notIncludes`: queries the subject formula for the
 * object's statements and maps the solutions with `answer`. An unbound or
 * non-formula operand gives no solutions once the subject is ground, and is
 * not ready otherwise.
 */
const included = (
  firstN3Term: Model.N3Term,
  secondN3Term: Model.N3Term,
  bindings: Bindings,
  ctx: Context,
  answer: (found: Array<Bindings>) => Array<Bindings>,
): Answer => {
  const scope = scopeOf(firstN3Term, ctx);
  const goals = goalsOf(secondN3Term);
  if (Option.isNone(scope) || Option.isNone(goals)) return noneOnceReady(firstN3Term);
  return solutions(answer(ctx.query(scope.value, goals.value, bindings, false)));
};

const logBuiltins = {
  equalTo: (firstN3Term, secondN3Term, bindings, ctx) =>
    solutions(ctx.unify(firstN3Term, secondN3Term, bindings)),
  notEqualTo: (firstN3Term, secondN3Term, bindings) =>
    !ready(firstN3Term) || !ready(secondN3Term)
      ? notReady
      : solutions(firstN3Term.key !== secondN3Term.key ? [bindings] : []),
  includes: (firstN3Term, secondN3Term, bindings, ctx) =>
    included(firstN3Term, secondN3Term, bindings, ctx, (found) => found),
  notIncludes: (firstN3Term, secondN3Term, bindings, ctx) =>
    included(firstN3Term, secondN3Term, bindings, ctx, (found) =>
      Array.isReadonlyArrayEmpty(found) ? [bindings] : [],
    ),
  conjunction: (firstN3Term, secondN3Term, bindings, ctx) => {
    if (!ready(firstN3Term)) return notReady;
    if (!Model.isCollection(firstN3Term)) return solutions([]);
    const parts = Option.all(firstN3Term.items.map(goalsOf));
    if (Option.isNone(parts)) return solutions([]);
    return solutions(ctx.unify(secondN3Term, new Model.Formula(parts.value.flat()), bindings));
  },
  conclusion: (firstN3Term, secondN3Term, bindings, ctx) => {
    const emptyFormula = firstN3Term.key === TRUE.key ? Model.emptyFormula : firstN3Term;
    if (!Model.isFormula(emptyFormula)) return noneOnceReady(firstN3Term);
    return solutions(ctx.unify(secondN3Term, ctx.conclusion(emptyFormula), bindings));
  },
  uri: (firstN3Term, secondN3Term, bindings, ctx) => {
    if (Guards.isNamedNode(firstN3Term))
      return solutions(ctx.unify(secondN3Term, Term.literal(firstN3Term.value), bindings));
    if (Guards.isLiteral(secondN3Term))
      return solutions(ctx.unify(firstN3Term, Term.namedNode(secondN3Term.value), bindings));
    return noneOnceReady(firstN3Term);
  },
  dtlit: (firstN3Term, secondN3Term, bindings, ctx) => {
    const pair = pairOf(firstN3Term);
    if (Option.isSome(pair) && ready(firstN3Term)) {
      const [lex, dt] = pair.value;
      if (!Guards.isLiteral(lex) || !Guards.isNamedNode(dt)) return solutions([]);
      return solutions(ctx.unify(secondN3Term, Term.literal(lex.value, dt), bindings));
    }
    if (Guards.isLiteral(secondN3Term)) {
      return solutions(
        ctx.unify(
          firstN3Term,
          new Model.Collection([Term.literal(secondN3Term.value), secondN3Term.datatype]),
          bindings,
        ),
      );
    }
    return notReady;
  },
  langlit: (firstN3Term, secondN3Term, bindings, ctx) => {
    const pair = pairOf(firstN3Term);
    if (Option.isSome(pair) && ready(firstN3Term)) {
      const [lex, lang] = pair.value;
      if (!Guards.isLiteral(lex) || !Guards.isLiteral(lang)) return solutions([]);
      return solutions(ctx.unify(secondN3Term, Term.literal(lex.value, lang.value), bindings));
    }
    if (Guards.isLiteral(secondN3Term) && secondN3Term.language !== '') {
      return solutions(
        ctx.unify(
          firstN3Term,
          new Model.Collection([
            Term.literal(secondN3Term.value),
            Term.literal(secondN3Term.language),
          ]),
          bindings,
        ),
      );
    }
    return notReady;
  },
  rawType: (firstN3Term, secondN3Term, bindings, ctx) => {
    if (!ready(firstN3Term)) return notReady;
    const type = Model.isFormula(firstN3Term)
      ? log.Formula
      : Guards.isLiteral(firstN3Term)
        ? log.Literal
        : Model.isCollection(firstN3Term)
          ? log.List
          : log.Other;
    return solutions(ctx.unify(secondN3Term, type, bindings));
  },
  collectAllIn: (firstN3Term, secondN3Term, bindings, ctx) =>
    solutions(
      Option.match(
        Option.flatMap(tripleOf(firstN3Term), ([template, where, result]) =>
          Option.map(
            Option.all([scopeOf(secondN3Term, ctx), goalsOf(where)]),
            ([scope, goals]) => ({
              template,
              result,
              scope,
              goals,
            }),
          ),
        ),
        {
          onNone: noSolutions,
          onSome: ({ template, result, scope, goals }) => {
            const values = ctx
              .query(scope, goals, bindings, true)
              .map((sol) => Model.substitute(template, sol));
            return ctx.unify(result, new Model.Collection(values), bindings);
          },
        },
      ),
    ),
  forAllIn: (firstN3Term, secondN3Term, bindings, ctx) =>
    solutions(
      Option.match(
        Option.flatMap(pairOf(firstN3Term), ([n3Term, target]) => {
          const where = goalsOf(n3Term);
          const then = goalsOf(target);
          return Option.all([scopeOf(secondN3Term, ctx), where, then]);
        }),
        {
          onNone: noSolutions,
          onSome: ([scope, where, then]) =>
            ctx
              .query(scope, where, bindings, true)
              .every((sol) => Array.isReadonlyArrayNonEmpty(ctx.query(scope, then, sol, true)))
              ? [bindings]
              : [],
        },
      ),
    ),
} satisfies Record.ReadonlyRecord<string, Builtin>;

const table = MutableHashMap.empty<string, Builtin>();
const namespaces: ReadonlyArray<readonly [string, Record.ReadonlyRecord<string, Builtin>]> = [
  [math.base, mathBuiltins],
  [string.base, stringBuiltins],
  [list.base, listBuiltins],
  [log.base, logBuiltins],
];
namespaces.forEach(([ns, builtins]) => {
  Record.toEntries(builtins).forEach(([name, builtin]) =>
    MutableHashMap.set(table, ns + name, builtin),
  );
});

/** @internal */
export const builtinFor = (predicate: Model.N3Term): Option.Option<Builtin> =>
  Guards.isNamedNode(predicate) ? MutableHashMap.get(table, predicate.value) : Option.none();

/** The IRIs of all supported builtins. @internal */
export const builtinIris: ReadonlyArray<string> = Array.fromIterable(MutableHashMap.keys(table));

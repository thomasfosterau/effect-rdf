/**
 * SPARQL algebra to SQL translation.
 *
 * `compile` translates an algebra tree into a single SQL `SELECT` over the
 * store's tables (term dictionary + quads of term ids), or reports that the
 * tree is not (exactly) translatable — the store then lets the generic engine
 * evaluate that node and offers its children again.
 *
 * Solutions are rows whose columns hold term ids (`NULL` = unbound). Terms
 * that are not in the dictionary but are needed by the query (constants of
 * `VALUES`, `BIND`, …) get negative, query-local ids. Integer results of
 * `COUNT` are carried as plain integers. The store then reads the terms of the
 * ids it has not read before.
 *
 * Translated: BGPs (self-joins of the quads table, triple term patterns
 * through the dictionary), `+`, `*` and `?` property paths over a chain of
 * properties (a recursive query), `Join`, `LeftJoin` (with the filter in the `ON`
 * clause), `Union` (`UNION ALL` with `NULL` padding), `Minus` and
 * `[NOT] EXISTS` (correlated `NOT EXISTS` / `EXISTS`), `Filter`, `Graph`
 * (constant and variable), `Extend` with term-valued expressions, `Values`,
 * `Project`, `Distinct`, `Reduced`, `Slice` and `Group` with `COUNT` /
 * `SAMPLE`. Expressions: `&&`, `||`, `!`, `=`, `!=`, `<`, `>`, `<=`, `>=`,
 * `IN`, `NOT IN`, `BOUND`, `sameTerm`, `isIRI`, `isBlank`, `isLiteral`,
 * `isNumeric`, `isTriple`, `hasLang`, `hasLangDir`, `STR`, `LANG`,
 * `DATATYPE`, `STRLEN`, `STRSTARTS`, `STRENDS`, `CONTAINS`, `LANGMATCHES`,
 * `IF`, `COALESCE` and `EXISTS`, with SPARQL's error semantics (an error is
 * SQL `NULL`; SPARQL's `&&`/`||`/`!` coincide with SQL's three-valued logic).
 *
 * Comparisons are evaluated per row by the comparison class of the terms
 * (stored in the dictionary). Combinations of classes that SQL cannot compare
 * exactly (e.g. dates, arbitrary-precision decimals, float/double promotion)
 * are reported as `risks`: before running the query the store checks which
 * classes exist and falls back to the engine if a risk can occur.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Equal from 'effect/Equal';
import * as Match from 'effect/Match';
import * as HashMap from 'effect/HashMap';
import * as HashSet from 'effect/HashSet';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Term from '../../Term.ts';
import type * as Algebra from '../Algebra.ts';
import type * as Ast from '../Ast.ts';
import * as Expression from '../Expression.ts';
import type * as Store from '../Store.ts';
import type * as Dialect from './Dialect.ts';
import * as Enc from './internal/encoding.ts';
import * as Paths from './internal/paths.ts';
import * as Predicate from 'effect/Predicate';

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * What the translation needs to know besides the algebra.
 *
 * @since 0.1.0
 * @category models
 */
export interface TranslationContext {
  readonly dialect: Dialect.Dialect;
  readonly tables: Dialect.Tables;
  readonly dataset: Store.DatasetSpec;
  readonly activeGraph: Store.ActiveGraph;
}

/**
 * An output column of a compiled query: `id` columns hold term ids, `int` columns integers
 * (decoded as `xsd:integer`).
 *
 * @since 0.1.0
 * @category models
 */
export interface OutputColumn {
  readonly variable: string;
  readonly type: 'id' | 'int';
}

/**
 * A combination of comparison classes that the SQL cannot compare exactly.
 * The query is only exact if the combination cannot occur: a class marked
 * static is certainly present (it is the class of a constant operand);
 * otherwise it occurs if some term of the store (or a query-local constant)
 * has it.
 *
 * @since 0.1.0
 * @category models
 */
export interface Risk {
  readonly a: number;
  readonly aStatic: boolean;
  readonly b: number;
  readonly bStatic: boolean;
}

/**
 * A compiled query.
 *
 * @since 0.1.0
 * @category models
 */
export interface CompiledQuery {
  /** The SQL text (with dialect placeholders). */
  readonly sql: string;
  readonly params: ReadonlyArray<unknown>;
  /** The output columns, in the order of the result rows. */
  readonly columns: ReadonlyArray<OutputColumn>;
  /** Query-local terms (by negative id). */
  readonly locals: HashMap.HashMap<number, Term.GroundTerm>;
  /** The comparison classes of the query-local terms. */
  readonly localClasses: HashSet.HashSet<number>;
  readonly risks: ReadonlyArray<Risk>;
}

/**
 * Whether the risks of a compiled query can occur, given the comparison
 * classes present in the store.
 *
 * @since 0.1.0
 * @category utils
 */
export const isRisky = (
  compiled: CompiledQuery,
  storeClasses: HashSet.HashSet<number>,
): boolean => {
  const present = (code: number) =>
    HashSet.has(storeClasses, code) || HashSet.has(compiled.localClasses, code);
  return compiled.risks.some(
    (risk) => (risk.aStatic || present(risk.a)) && (risk.bStatic || present(risk.b)),
  );
};

class Unsupported {
  readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
}

const unsupported = (reason: string): never => {
  throw new Unsupported(reason);
};

// -----------------------------------------------------------------------------
// Constants
// -----------------------------------------------------------------------------

/** Terms by key. */
type TermsByKey = MutableHashMap.MutableHashMap<string, Term.GroundTerm>;

/** Whether a term (pattern) is a triple term with no variables. */
const isGroundTriple = (target: Ast.TermPattern | Term.Term): target is Term.Triple =>
  Term.isTriple(target) && Term.isGround(target);

const collectTerm = (term: Ast.TermPattern | Term.Term, out: TermsByKey): void => {
  return Match.value(term).pipe(
    Match.tag('NamedNode', 'Literal', (target) => {
      MutableHashMap.set(out, target.key, target);
      return;
    }),
    Match.tag('Triple', (triple) => {
      if (isGroundTriple(triple)) {
        MutableHashMap.set(out, triple.key, triple);
      } else {
        collectTerm(triple.subject, out);
        collectTerm(triple.predicate, out);
        collectTerm(triple.object, out);
      }
      return;
    }),
    Match.orElse(() => undefined),
  );
};

const collectExpression = (expression: Algebra.Expression, out: TermsByKey): void => {
  Match.value(expression).pipe(
    Match.tag('Operation', 'FunctionCall', (call) =>
      call.args.forEach((arg) => collectExpression(arg, out)),
    ),
    Match.tag('Exists', (existsExpression) => collectOperation(existsExpression.input, out)),
    Match.orElse((target) => collectTerm(target, out)),
  );
};

/** The endpoint of a path may be a blank node, which the engine reached in a longer one. */
const collectEndpoint = (term: Ast.TermPattern, out: TermsByKey): void => {
  if (Term.isBlankNode(term)) MutableHashMap.set(out, term.key, term);
  else collectTerm(term, out);
};

const collectPath = (path: Ast.Path, out: TermsByKey): void =>
  Match.value(path).pipe(
    Match.tag('PathLink', (link) => collectTerm(link.iri, out)),
    Match.tag('PathSequence', 'PathAlternative', (many) =>
      many.paths.forEach((part) => collectPath(part, out)),
    ),
    Match.tag('PathNegated', (negated) =>
      [...negated.iris, ...negated.inverse].forEach((iri) => collectTerm(iri, out)),
    ),
    Match.orElse((one) => collectPath(one.path, out)),
  );

const collectOperation = (operation: Algebra.Operation, out: TermsByKey): void => {
  return Match.value(operation).pipe(
    Match.tag('Bgp', (op) =>
      op.patterns.forEach((pattern) => {
        collectTerm(pattern.subject, out);
        collectTerm(pattern.predicate, out);
        collectTerm(pattern.object, out);
      }),
    ),
    Match.tag('Path', (op) => {
      collectEndpoint(op.subject, out);
      collectEndpoint(op.object, out);
      collectPath(op.path, out);
      return;
    }),
    Match.tag('Join', 'Union', 'Minus', (op) => {
      collectOperation(op.left, out);
      collectOperation(op.right, out);
      return;
    }),
    Match.tag('LeftJoin', (op) => {
      collectOperation(op.left, out);
      collectOperation(op.right, out);
      if (op.expression !== undefined) collectExpression(op.expression, out);
      return;
    }),
    Match.tag('Filter', (op) => {
      collectExpression(op.expression, out);
      collectOperation(op.input, out);
      return;
    }),
    Match.tag('Extend', (op) => {
      collectExpression(op.expression, out);
      collectOperation(op.input, out);
      return;
    }),
    Match.tag('Graph', (op) => {
      collectTerm(op.name, out);
      collectOperation(op.input, out);
      return;
    }),
    Match.tag('Values', (op) =>
      op.bindings.forEach((binding) =>
        Array.forEach(binding, ([, groundTerm]) => collectTerm(groundTerm, out)),
      ),
    ),
    Match.tag('Group', 'OrderBy', 'Project', 'Distinct', 'Reduced', 'Slice', 'Service', (op) => {
      collectOperation(op.input, out);
      return;
    }),
    Match.exhaustive,
  );
};

/**
 * The constant terms of an algebra tree (and of the dataset) whose
 * dictionary ids the translation needs.
 *
 * @since 0.1.0
 * @category utils
 */
export const constants = (
  op: Algebra.Operation,
  context: Pick<TranslationContext, 'dataset' | 'activeGraph'>,
): ReadonlyArray<Term.GroundTerm> => {
  const out: TermsByKey = MutableHashMap.empty();
  collectOperation(op, out);
  const { defaultGraph, namedGraphs } = context.dataset;
  if (!Predicate.isString(defaultGraph)) {
    defaultGraph.forEach((graph) => {
      if (!Term.isDefaultGraph(graph)) MutableHashMap.set(out, graph.key, graph);
    });
  }
  if (!Predicate.isString(namedGraphs)) {
    namedGraphs.forEach((namedGraph) => MutableHashMap.set(out, namedGraph.key, namedGraph));
  }
  if (Predicate.isTagged(context.activeGraph, 'NamedGraph')) {
    MutableHashMap.set(out, context.activeGraph.graph.key, context.activeGraph.graph);
  }
  MutableHashMap.set(out, TRUE.key, TRUE);
  MutableHashMap.set(out, FALSE.key, FALSE);
  return Array.fromIterable(MutableHashMap.values(out));
};

// -----------------------------------------------------------------------------
// Blocks
// -----------------------------------------------------------------------------

interface Col {
  readonly sql: string;
  readonly nullable: boolean;
  readonly type: 'id' | 'int';
}

/** The columns of a block, by variable (in order of binding). */
type Cols = MutableHashMap.MutableHashMap<string, Col>;

/** Column types without their SQL, by variable. */
type ColTypes = MutableHashMap.MutableHashMap<string, Omit<Col, 'sql'>>;

interface Item {
  readonly source: string;
  readonly alias: string;
  /** The `ON` condition of a `LEFT JOIN`; inner joins have none. */
  readonly left: Option.Option<string>;
  /** Whether SQLite must read it after the items before it, as the optimizer ordered them. */
  readonly ordered: boolean;
}

/** A FROM item joined unconditionally. */
const inner = (source: string, alias: string): Item => ({
  source,
  alias,
  left: Option.none(),
  ordered: false,
});

/** A FROM item that leaves the rows with no match, with its columns `NULL`. */
const outer = (source: string, alias: string, on: string): Item => ({
  source,
  alias,
  left: Option.some(on),
  ordered: false,
});

/** A `SELECT` under construction: FROM items, WHERE conditions and variables. */
interface Block {
  readonly items: ReadonlyArray<Item>;
  readonly where: ReadonlyArray<string>;
  readonly cols: Cols;
}

/** A block selecting from one subquery. */
interface Wrapped extends Block {
  readonly items: readonly [Item];
}

const EMPTY: Block = { items: [], where: [], cols: MutableHashMap.empty() };

/** Whether a block is the unit (no items, conditions or columns). */
const isUnit = (block: Block): boolean =>
  Array.isReadonlyArrayEmpty(block.items) &&
  Array.isReadonlyArrayEmpty(block.where) &&
  MutableHashMap.isEmpty(block.cols);

type GraphCtx =
  | { readonly kind: 'default' }
  | { readonly kind: 'const'; readonly id: number }
  | { readonly kind: 'var'; readonly hidden: string };

/** A path and how often it may be taken, for `path+`, `path*` and `path?`. */
const repeatOf = Match.type<Ast.Path>().pipe(
  Match.tag('PathOneOrMore', ({ path }) => Option.some({ path, zero: false, many: true })),
  Match.tag('PathZeroOrMore', ({ path }) => Option.some({ path, zero: true, many: true })),
  Match.tag('PathZeroOrOne', ({ path }) => Option.some({ path, zero: true, many: false })),
  Match.orElse(() => Option.none()),
);

const isOpenPath = (op: Algebra.Operation): boolean =>
  Predicate.isTagged(op, 'Path') && Term.isVariable(op.subject) && Term.isVariable(op.object);

const isHidden = (name: string): boolean => name.startsWith('#');

/** The distinct values of `items`, in order of first occurrence. */
const distinct = <A extends string | number>(items: Iterable<A>): Array<A> =>
  Array.fromIterable(MutableHashSet.fromIterable(items));

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const TRUE = new Term.Literal('true', Term.namedNode(`${XSD}boolean`));
const FALSE = new Term.Literal('false', Term.namedNode(`${XSD}boolean`));

// -----------------------------------------------------------------------------
// Expression operands
// -----------------------------------------------------------------------------

type Scalar = string | number | boolean;

/** A statically known value: none is SQL `NULL`. */
type Static = Option.Option<Scalar>;

/** A field of an operand: statically known or a SQL expression. */
type F = { readonly s: Static } | { readonly q: string };

type C = boolean | string;

/** The join condition of two columns of one variable, and their merged column. */
interface JoinCompat {
  readonly cond: string;
  readonly merged: Col;
}

/** Numeric-promotion branches of a comparison, and the class pairs they handle. */
interface Promotions {
  readonly branches: Array<readonly [C, string]>;
  readonly handled: MutableHashSet.MutableHashSet<string>;
}

interface Fields {
  /** Possible comparison classes (none = any). */
  readonly classes: Option.Option<ReadonlyArray<number>>;
  readonly isNull: F;
  readonly cls: F;
  readonly kind: F;
  readonly value: F;
  readonly datatype: F;
  readonly lang: F;
  readonly dir: F;
  readonly num: F;
}

type Operand =
  /** A term-valued expression (`id` is its term id). */
  | (Fields & { readonly tag: 'term'; readonly id: F })
  /** A constant term. */
  | (Fields & { readonly tag: 'const'; readonly id: F; readonly term: Term.GroundTerm })
  /** A boolean (`bool` is its SQL boolean). */
  | (Fields & { readonly tag: 'bool'; readonly bool: string })
  | (Fields & { readonly tag: 'int' })
  | (Fields & { readonly tag: 'str' })
  | (Fields & { readonly tag: 'iri' })
  | (Fields & { readonly tag: 'null' });

/** The term id of a term-valued operand. */
const operandId = (operand: Operand): Option.Option<F> =>
  operand.tag === 'term' || operand.tag === 'const' ? Option.some(operand.id) : Option.none();

const firstCallback = (scalar: Scalar): F => ({ s: Option.some(scalar) });
const SO = (state: Static): F => ({ s: state });
const SNULL: F = { s: Option.none() };
const secondCallback = (query: string): F => ({ q: query });
const isStatic = (field: F): field is { readonly s: Static } => 's' in field;

/** The statically known number of a field. */
const staticNumber = (field: F): Option.Option<number> =>
  isStatic(field) ? Option.filter(field.s, Predicate.isNumber) : Option.none();

/** Whether a field is statically the value `v`. */
const isStaticValue = (field: F, scalar: Scalar): boolean =>
  isStatic(field) && Option.exists(field.s, (state) => state === scalar);

const RISK_ORDER: ReadonlyArray<readonly [number, number]> = [
  [1, 3],
  [2, 3],
  [8, 1],
  [8, 2],
  [8, 3],
  [8, 8],
  [11, 1],
  [11, 2],
  [11, 3],
  [11, 8],
  [11, 11],
  [7, 7],
];
const RISK_EQUAL: ReadonlyArray<readonly [number, number]> = [...RISK_ORDER, [10, 10]];

/** The SQL conditions of `cs` (dropping the statically known ones). */
const conditions = (cs: ReadonlyArray<C>): Array<string> => cs.filter(Predicate.isString);

const and = (...cs: ReadonlyArray<C>): C => {
  if (cs.includes(false)) return false;
  const parts = conditions(cs);
  return Array.match(parts, {
    onEmpty: () => true,
    onNonEmpty: ([first, ...rest]) =>
      Array.isReadonlyArrayEmpty(rest) ? first : `(${parts.join(' AND ')})`,
  });
};

const or = (...cs: ReadonlyArray<C>): C => {
  if (cs.includes(true)) return true;
  const parts = conditions(cs);
  return Array.match(parts, {
    onEmpty: () => false,
    onNonEmpty: ([first, ...rest]) =>
      Array.isReadonlyArrayEmpty(rest) ? first : `(${parts.join(' OR ')})`,
  });
};

const condSql = (current: C): string =>
  current === true ? 'TRUE' : current === false ? 'FALSE' : current;

const isLive = (branch: readonly [C, string]): branch is readonly [string, string] =>
  Predicate.isString(branch[0]);

/**
 * A `CASE` of the branches up to the first that always holds (whose value is
 * then the `ELSE`), dropping the branches that never hold.
 */
const caseOf = (branches: ReadonlyArray<readonly [C, string]>, otherwise: string): string => {
  const fallback = Option.match(
    Array.findFirst(branches, ([current]) => current === true),
    { onNone: () => otherwise, onSome: ([, value]) => value },
  );
  const live = Array.takeWhile(branches, ([current]) => current !== true).filter(isLive);
  if (Array.isReadonlyArrayEmpty(live)) return fallback;
  return `(CASE ${live.map(([word, raw]) => `WHEN ${word} THEN ${raw}`).join(' ')} ELSE ${fallback} END)`;
};

// -----------------------------------------------------------------------------
// Compiler
// -----------------------------------------------------------------------------

interface Env {
  readonly cols: Cols;
  readonly graph: GraphCtx;
}

/** A query-local term and its (negative) id. */
interface Local {
  readonly id: number;
  readonly term: Term.GroundTerm;
}

/** Aliases of the dictionary by the term id expression that it is joined on. */
type Lookups = MutableHashMap.MutableHashMap<string, string>;

/** Query-local terms by key. */
type Locals = MutableHashMap.MutableHashMap<string, Local>;

/** An aggregate of a `GROUP`: the SQL of its value over the grouped subquery `s`. */
interface Aggregate {
  readonly target: string;
  readonly sql: (s: string) => string;
  readonly col: Omit<Col, 'sql'>;
}

/** A group key variable (`source`, bound to `col`) and the variable it is projected as. */
interface GroupKey {
  readonly source: string;
  readonly target: string;
  readonly col: Col;
}

/** The input of a `GRAPH ?var` and the column of its graph ids. */
interface GraphInput {
  readonly input: Block;
  readonly gcol: Col;
}

/** A variable of both sides of a `MINUS`, with its column on each side. */
interface Shared {
  readonly name: string;
  readonly left: Col;
  readonly right: Col;
}

/** A block to cut with `LIMIT`, and its `ORDER BY` clause (empty if it has none). */
interface Ordered {
  readonly input: Block;
  readonly order: string;
}

const project = (input: Block, variables: ReadonlyArray<Term.Variable>): Block => {
  const keep = MutableHashSet.fromIterable(variables.map((variable) => variable.value));
  const cols: Cols = MutableHashMap.empty();
  MutableHashMap.forEach(input.cols, (col, name) => {
    if (MutableHashSet.has(keep, name) || isHidden(name)) MutableHashMap.set(cols, name, col);
  });
  return { ...input, cols };
};

class Compiler {
  readonly dialect: Dialect.Dialect;
  readonly T: string;
  readonly Q: string;
  readonly G: string;
  counter = 0;
  readonly colNames = MutableHashMap.empty<string, string>();
  readonly params: Array<unknown> = [];
  readonly paramIndex = MutableHashMap.empty<string, number>();
  readonly risks: Array<Risk> = [];
  readonly localClasses = MutableHashSet.empty<number>();
  /** The columns of quads, which never hold a query-local id. */
  readonly stored = MutableHashSet.empty<string>();
  /** The query of each block cut with `LIMIT`, whose order is lost when it is a subquery. */
  readonly sliced = new WeakMap<Block, string>();
  /** The dictionary rows that the enclosing filters may join, outermost first. */
  readonly lookups: Array<Lookups> = [];

  readonly context: TranslationContext;
  readonly resolve: (term: Term.GroundTerm) => Option.Option<number>;
  /** Query-local terms, by key (stable across the two compilation passes). */
  readonly locals: Locals;
  /** Whether the query-local terms are complete (second pass). */
  readonly localsKnown: boolean;

  constructor(
    context: TranslationContext,
    resolve: (term: Term.GroundTerm) => Option.Option<number>,
    locals: Locals,
    localsKnown: boolean,
  ) {
    this.context = context;
    this.resolve = resolve;
    this.locals = locals;
    this.localsKnown = localsKnown;
    this.dialect = context.dialect;
    this.T = context.tables.terms;
    this.Q = context.tables.quads;
    this.G = context.tables.graphs;
  }

  alias(prefix: string): string {
    return `${prefix}${this.counter++}`;
  }

  col(name: string): string {
    return Option.getOrElse(MutableHashMap.get(this.colNames, name), () => {
      const character = `c${MutableHashMap.size(this.colNames)}`;
      MutableHashMap.set(this.colNames, name, character);
      return character;
    });
  }

  param(value: string): string {
    const orElse = Option.getOrElse(MutableHashMap.get(this.paramIndex, value), () => {
      this.params.push(value);
      const count = this.params.length;
      MutableHashMap.set(this.paramIndex, value, count);
      return count;
    });
    return this.dialect.castText(`\ue000${orElse}\ue000`);
  }

  lit(scalar: Scalar): string {
    if (Predicate.isBoolean(scalar)) return scalar ? 'TRUE' : 'FALSE';
    if (Predicate.isNumber(scalar)) {
      if (!Number.isFinite(scalar)) return 'NULL';
      return Number.isInteger(scalar) && Math.abs(scalar) < 1e15
        ? String(scalar)
        : this.dialect.castDouble(String(scalar));
    }
    return this.param(scalar);
  }

  /** A statically known value as SQL (none is `NULL`). */
  litOf(value: Static): string {
    return Option.match(value, { onNone: () => 'NULL', onSome: (scalar) => this.lit(scalar) });
  }

  f(field: F): string {
    return isStatic(field) ? this.litOf(field.s) : field.q;
  }

  /** The id of a constant term (a query-local negative id if it is not in the dictionary). */
  idOf(term: Term.GroundTerm | Term.DefaultGraph): number {
    if (Term.isDefaultGraph(term)) return 0;
    return Option.getOrElse(this.resolve(term), () => this.localId(term));
  }

  /** The query-local id of a term that is not in the dictionary. */
  localId(term: Term.GroundTerm): number {
    const local = Option.getOrElse(MutableHashMap.get(this.locals, term.key), () => {
      const created: Local = { id: -(MutableHashMap.size(this.locals) + 1), term };
      MutableHashMap.set(this.locals, term.key, created);
      return created;
    });
    MutableHashSet.add(this.localClasses, Enc.classify(term).cls);
    return local.id;
  }

  // --- rendering --------------------------------------------------------------

  from(items: ReadonlyArray<Item>): string {
    if (!Array.isReadonlyArrayNonEmpty(items)) return '';
    const [first, ...rest] = items;
    const joins = rest.map((it) =>
      Option.match(it.left, {
        onNone: () =>
          it.ordered
            ? ` CROSS JOIN ${it.source} ${it.alias}`
            : ` JOIN ${it.source} ${it.alias} ON TRUE`,
        onSome: (on) => ` LEFT JOIN ${it.source} ${it.alias} ON ${on}`,
      }),
    );
    return ` FROM ${first.source} ${first.alias}${joins.join('')}`;
  }

  whereClause(where: ReadonlyArray<string>): string {
    return Array.isReadonlyArrayEmpty(where) ? '' : ` WHERE ${where.join(' AND ')}`;
  }

  nullCol(type: 'id' | 'int'): string {
    return type === 'id' ? this.dialect.nullId : this.dialect.castId('NULL');
  }

  render(
    block: Block,
    names: ReadonlyArray<string> = Array.fromIterable(MutableHashMap.keys(block.cols)),
    options: {
      readonly distinct?: boolean;
      readonly types?: MutableHashMap.MutableHashMap<string, 'id' | 'int'>;
    } = {},
  ): string {
    const { types } = options;
    const select = names.map((name) => {
      const sql = Option.match(MutableHashMap.get(block.cols, name), {
        onNone: () =>
          this.nullCol(
            types === undefined
              ? 'id'
              : Option.getOrElse(MutableHashMap.get(types, name), () => 'id' as const),
          ),
        onSome: (col) => col.sql,
      });
      return `${sql} AS ${this.col(name)}`;
    });
    return `SELECT ${options.distinct === true ? 'DISTINCT ' : ''}${Array.isReadonlyArrayEmpty(select) ? '1 AS one' : select.join(', ')}${this.from(block.items)}${this.whereClause(block.where)}`;
  }

  /**
   * The input of a `LIMIT` and its `ORDER BY` clause. Only integers (counts)
   * are ordered: the order of terms is not one that SQL can reproduce.
   */
  ordered(op: Algebra.Operation, graphCtx: GraphCtx, unit: Block): Ordered {
    if (Predicate.isTagged(op, 'Project')) {
      const { input, order } = this.ordered(op.input, graphCtx, unit);
      return { input: project(input, op.variables), order };
    }
    if (!Predicate.isTagged(op, 'OrderBy'))
      return { input: this.op(op, graphCtx, unit), order: '' };
    const input = this.op(op.input, graphCtx, unit);
    const keys = op.conditions.map(({ expression, descending }) => {
      const col = Term.isVariable(expression)
        ? MutableHashMap.get(input.cols, expression.value)
        : Option.none();
      return Option.isSome(col) && col.value.type === 'int' && !col.value.nullable
        ? `${col.value.sql}${descending ? ' DESC' : ''}`
        : unsupported('ORDER BY of terms is evaluated by the engine');
    });
    return { input, order: ` ORDER BY ${keys.join(', ')}` };
  }

  /** Wraps SQL as a subquery item. */
  wrapSql(sql: string, cols: ColTypes): Wrapped {
    const alias = this.alias('s');
    const out: Cols = MutableHashMap.empty();
    MutableHashMap.forEach(cols, (col, name) => {
      MutableHashMap.set(out, name, { ...col, sql: `${alias}.${this.col(name)}` });
    });
    return { items: [inner(`(${sql})`, alias)], where: [], cols: out };
  }

  wrap(block: Block, options: { readonly distinct?: boolean } = {}): Wrapped {
    return this.wrapSql(this.render(block, undefined, options), block.cols);
  }

  // --- joins ------------------------------------------------------------------

  compat(left: Col, right: Col): JoinCompat {
    if (left.type !== right.type) return unsupported('Joining integer and term columns');
    if (!left.nullable && !right.nullable)
      return { cond: `${left.sql} = ${right.sql}`, merged: left };
    if (!left.nullable)
      return { cond: `(${right.sql} IS NULL OR ${right.sql} = ${left.sql})`, merged: left };
    if (!right.nullable)
      return { cond: `(${left.sql} IS NULL OR ${left.sql} = ${right.sql})`, merged: right };
    return {
      cond: `(${left.sql} IS NULL OR ${right.sql} IS NULL OR ${left.sql} = ${right.sql})`,
      merged: { sql: `COALESCE(${left.sql}, ${right.sql})`, nullable: true, type: left.type },
    };
  }

  join(left: Block, right: Block): Block {
    if (isUnit(right)) return left;
    if (isUnit(left)) return right;
    const cols = MutableHashMap.fromIterable(left.cols);
    const where = [...left.where, ...right.where];
    MutableHashMap.forEach(right.cols, (cb, name) =>
      Option.match(MutableHashMap.get(cols, name), {
        onNone: () => {
          MutableHashMap.set(cols, name, cb);
        },
        onSome: (ca) => {
          const { cond, merged } = this.compat(ca, cb);
          where.push(cond);
          MutableHashMap.set(cols, name, merged);
        },
      }),
    );
    return { items: [...left.items, ...right.items], where, cols };
  }

  /** Ensures a block has a FROM item (so that a LEFT JOIN can be appended). */
  anchored(block: Block): Block {
    if (Array.isReadonlyArrayNonEmpty(block.items)) return block;
    return { ...block, items: [inner('(SELECT 1 AS one)', this.alias('u'))] };
  }

  // --- operators --------------------------------------------------------------

  op(operation: Algebra.Operation, graphCtx: GraphCtx, unit: Block): Block {
    return Match.value(operation).pipe(
      Match.tag('Bgp', (op) =>
        Array.isReadonlyArrayEmpty(op.patterns) ? unit : this.bgp(op.patterns, graphCtx),
      ),
      Match.tag('Join', (op) => {
        // The engine takes an open path from the nodes that the other side binds.
        if (isOpenPath(op.left) || isOpenPath(op.right)) {
          return unsupported('Joining a path between two variables');
        }
        return this.join(this.op(op.left, graphCtx, unit), this.op(op.right, graphCtx, unit));
      }),
      Match.tag('LeftJoin', (op) => this.leftJoin(op, graphCtx, unit)),
      Match.tag('Filter', (op) => {
        const input = this.op(op.input, graphCtx, unit);
        return this.filter(input, op.expression, graphCtx);
      }),
      Match.tag('Union', (op) =>
        this.union(this.op(op.left, graphCtx, unit), this.op(op.right, graphCtx, unit)),
      ),
      Match.tag('Graph', (op) => this.graph(op, unit)),
      Match.tag('Extend', (op) => {
        const input = this.op(op.input, graphCtx, unit);
        if (MutableHashMap.has(input.cols, op.variable.value)) {
          return unsupported('BIND to a bound variable');
        }
        const col = this.termValued(
          this.operand(op.expression, { cols: input.cols, graph: graphCtx }),
        );
        const cols = MutableHashMap.fromIterable(input.cols);
        MutableHashMap.set(cols, op.variable.value, col);
        return { ...input, cols };
      }),
      Match.tag('Minus', (op) =>
        this.minus(this.op(op.left, graphCtx, unit), this.op(op.right, graphCtx, unit)),
      ),
      Match.tag('Group', (op) => this.group(op, graphCtx, unit)),
      Match.tag('Project', (op) => project(this.op(op.input, graphCtx, unit), op.variables)),
      Match.tag('Distinct', (op) =>
        this.wrap(this.op(op.input, graphCtx, unit), { distinct: true }),
      ),
      Match.tag('Reduced', (op) => this.op(op.input, graphCtx, unit)),
      Match.tag('Slice', (op) => {
        if (graphCtx.kind === 'var') return unsupported('Slice inside GRAPH ?var');
        const { input, order } = this.ordered(op.input, graphCtx, unit);
        const text = `${this.render(input)}${order}${this.dialect.limitOffset(op.limit, op.offset)}`;
        const block = this.wrapSql(text, input.cols);
        this.sliced.set(block, text);
        return block;
      }),
      Match.tag('Values', (op) => {
        // Like the engine, inline data does not see the context solution.
        return this.values(op);
      }),
      Match.tag('OrderBy', () => unsupported('ORDER BY is evaluated by the engine')),
      Match.tag('Path', (op) => this.path(op, graphCtx)),
      Match.tag('Service', () => unsupported('SERVICE is evaluated by the engine')),
      Match.exhaustive,
    );
  }

  /**
   * A filtered block. The terms its condition reads are joined once each,
   * rather than looked up for each use.
   */
  filter(input: Block, expression: Algebra.Expression, graph: GraphCtx): Block {
    const scope: Lookups = MutableHashMap.empty();
    MutableHashMap.forEach(input.cols, (col) => {
      if (col.type === 'id') MutableHashMap.set(scope, col.sql, this.alias('t'));
    });
    this.lookups.push(scope);
    const cond = this.ebv(this.operand(expression, { cols: input.cols, graph }));
    this.lookups.pop();
    if (cond === 'TRUE') return input;
    const used = Array.fromIterable(scope).filter(([, alias]) => cond.includes(`${alias}.`));
    const where = [...input.where, cond];
    if (Array.isReadonlyArrayEmpty(used)) return { ...input, where };
    const terms = used.map(([id, alias]) => outer(this.T, alias, `${alias}.id = ${id}`));
    return { ...input, items: [...this.anchored(input).items, ...terms], where };
  }

  // --- BGP --------------------------------------------------------------------

  bgp(patterns: ReadonlyArray<Ast.TriplePattern>, ctx: GraphCtx): Block {
    const items: Array<Item> = [];
    const from = (source: string, alias: string) => {
      items.push({ ...inner(source, alias), ordered: Array.isReadonlyArrayNonEmpty(items) });
    };
    const where: Array<string> = [];
    const cols: Cols = MutableHashMap.empty();
    const bind = (name: string, sql: string) =>
      Option.match(MutableHashMap.get(cols, name), {
        onNone: () => {
          MutableHashMap.set(cols, name, { sql, nullable: false, type: 'id' });
          MutableHashSet.add(this.stored, sql);
        },
        onSome: (col) => {
          where.push(`${col.sql} = ${sql}`);
        },
      });
    const position = (termPattern: Ast.TermPattern, sql: string, bound: Array<string>): void => {
      return Match.value(termPattern).pipe(
        Match.tag('Variable', (pattern) => {
          bind(pattern.value, sql);
          return;
        }),
        Match.tag('BlankNode', () => unsupported('Blank node in a pattern')),
        Match.tag('NamedNode', 'Literal', (pattern) => {
          bound.push(`${sql} = ${this.idOf(pattern)}`);
          return;
        }),
        Match.tag('Triple', (pattern) => {
          if (isGroundTriple(pattern)) {
            bound.push(`${sql} = ${this.idOf(pattern)}`);
            return;
          }
          const ta = this.alias('t');
          from(this.T, ta);
          where.push(`${ta}.id = ${sql}`, `${ta}.kind = ${Enc.Kind.Triple}`);
          position(pattern.subject, `${ta}.sub`, where);
          position(pattern.predicate, `${ta}.pre`, where);
          position(pattern.object, `${ta}.obj`, where);
          return;
        }),
        Match.exhaustive,
      );
    };
    const { defaultGraph } = this.context.dataset;
    patterns.forEach((pattern) => {
      const aliasText = this.alias('q');
      const merged =
        ctx.kind === 'default' &&
        (defaultGraph === 'union' ||
          (globalThis.Array.isArray(defaultGraph) && defaultGraph.length > 1));
      if (merged) {
        // The default graph is a merge of several graphs: match each triple once.
        const conds: Array<string> = [];
        if (!Predicate.isString(defaultGraph)) {
          conds.push(`g IN (${defaultGraph.map((item) => this.idOf(item)).join(', ')})`);
        }
        const deferred: Array<() => void> = [];
        const positionIn = (termPattern: Ast.TermPattern, column: string) => {
          if (
            Term.isVariable(termPattern) ||
            (Term.isTriple(termPattern) && !Term.isGround(termPattern))
          ) {
            deferred.push(() => position(termPattern, `${aliasText}.${column}`, where));
          } else position(termPattern, column, conds);
        };
        positionIn(pattern.subject, 's');
        positionIn(pattern.predicate, 'p');
        positionIn(pattern.object, 'o');
        from(
          `(SELECT DISTINCT s, p, o FROM ${this.Q}${Array.isReadonlyArrayNonEmpty(conds) ? ` WHERE ${conds.join(' AND ')}` : ''})`,
          aliasText,
        );
        deferred.forEach((transform) => transform());
        return;
      }
      from(this.Q, aliasText);
      Match.value(ctx).pipe(
        Match.when({ kind: 'default' }, () => {
          if (defaultGraph === 'default') where.push(`${aliasText}.g = 0`);
          else if (!Predicate.isString(defaultGraph) && Predicate.isTupleOf(defaultGraph, 1)) {
            where.push(`${aliasText}.g = ${this.idOf(defaultGraph[0])}`);
          } else where.push('1 = 0');
        }),
        Match.when({ kind: 'const' }, (graph) => {
          where.push(`${aliasText}.g = ${graph.id}`);
        }),
        Match.when({ kind: 'var' }, (graph) => {
          bind(graph.hidden, `${aliasText}.g`);
          where.push(this.namedGraphCond(`${aliasText}.g`));
        }),
        Match.exhaustive,
      );
      position(pattern.subject, `${aliasText}.s`, where);
      position(pattern.predicate, `${aliasText}.p`, where);
      position(pattern.object, `${aliasText}.o`, where);
    });
    return { items, where, cols };
  }

  // --- property paths ---------------------------------------------------------

  /** The conditions that the quad `alias` is in the active graph, whatever graph holds it. */
  inGraph(alias: string, ctx: GraphCtx): ReadonlyArray<string> {
    if (ctx.kind === 'const') return [`${alias}.g = ${ctx.id}`];
    if (ctx.kind === 'var') return unsupported('A repeated path inside GRAPH ?var');
    const { defaultGraph } = this.context.dataset;
    if (defaultGraph === 'default') return [`${alias}.g = 0`];
    if (Predicate.isString(defaultGraph)) return [];
    return Array.isReadonlyArrayEmpty(defaultGraph)
      ? ['1 = 0']
      : [`${alias}.g IN (${defaultGraph.map((graph) => this.idOf(graph)).join(', ')})`];
  }

  path(op: Algebra.Path, ctx: GraphCtx): Block {
    const repeat = repeatOf(op.path);
    const { subject, object } = op;
    const back = Term.isVariable(subject) && !Term.isVariable(object);
    const steps = Option.flatMap(repeat, ({ path }) => Paths.hops(path, back));
    if (Option.isNone(repeat) || Option.isNone(steps)) {
      return unsupported('A property path other than a repeated chain of properties');
    }
    const names: Paths.Names = {
      quads: this.Q,
      alias: (prefix) => this.alias(prefix),
      idOf: (term) => this.idOf(term),
      inGraph: (alias) => this.inGraph(alias, ctx),
    };
    const alias = this.alias('s');
    const column = (name: string): Col => ({
      sql: `${alias}.${name}`,
      nullable: false,
      type: 'id',
    });
    if (Term.isVariable(subject) && Term.isVariable(object)) {
      if (subject.value === object.value) return unsupported('A path from a variable to itself');
      const source = Paths.closure(steps.value, repeat.value, names);
      return {
        items: [inner(source, alias)],
        where: [],
        cols: MutableHashMap.make([subject.value, column('a')], [object.value, column('n')]),
      };
    }
    const [start, end] = back ? [object, subject] : [subject, object];
    const from = this.dialect.castId(String(this.endpoint(start)));
    const item = inner(Paths.reached(from, steps.value, repeat.value, names), alias);
    return Term.isVariable(end)
      ? { items: [item], where: [], cols: MutableHashMap.make([end.value, column('n')]) }
      : {
          items: [item],
          where: [`${alias}.n = ${this.endpoint(end)}`],
          cols: MutableHashMap.empty(),
        };
  }

  endpoint(term: Ast.TermPattern): number {
    return Term.isGroundTerm(term) && Term.isGround(term)
      ? this.idOf(term)
      : unsupported('A path from a triple pattern');
  }

  /** The condition that the graph id column `text` of a quad is a named graph of the dataset. */
  namedGraphCond(text: string): string {
    const named = this.context.dataset.namedGraphs;
    if (named === 'all') return `${text} <> 0`;
    if (Array.isReadonlyArrayEmpty(named)) return '1 = 0';
    return `${text} IN (${named.map((node) => this.idOf(node)).join(', ')})`;
  }

  /** A subquery listing the named graphs of the dataset (column `g`). */
  namedGraphsSource(): string {
    const named = this.context.dataset.namedGraphs;
    if (named === 'all') {
      return `(SELECT id AS g FROM ${this.G} UNION SELECT DISTINCT g FROM ${this.Q} WHERE g <> 0)`;
    }
    if (Array.isReadonlyArrayEmpty(named))
      return `(SELECT ${this.dialect.nullId} AS g WHERE 1 = 0)`;
    const alias = this.alias('n');
    return `(SELECT column1 AS g FROM (VALUES ${named.map((node) => `(${this.idOf(node)})`).join(', ')}) AS ${alias})`;
  }

  // --- other operators ---------------------------------------------------------

  values(op: Algebra.Values): Block {
    const vars = op.variables.map((variable) => variable.value);
    if (Array.isReadonlyArrayEmpty(op.bindings)) {
      const cols = MutableHashMap.fromIterable(
        vars.map((value): readonly [string, Col] => [
          value,
          { sql: this.dialect.nullId, nullable: true, type: 'id' },
        ]),
      );
      return { items: [], where: ['1 = 0'], cols };
    }
    const rows = op.bindings.map((binding) =>
      Array.isReadonlyArrayEmpty(vars)
        ? '(1)'
        : `(${vars
            .map((value) => {
              const groundTerm = binding.map.get(value);
              return groundTerm === undefined ? this.dialect.nullId : String(this.idOf(groundTerm));
            })
            .join(', ')})`,
    );
    const aliasText = this.alias('v');
    const select = Array.isReadonlyArrayEmpty(vars)
      ? 'column1 AS one'
      : vars.map((value, index) => `column${index + 1} AS ${this.col(value)}`);
    const cols = MutableHashMap.fromIterable(
      vars.map((value): readonly [string, Col] => [
        value,
        {
          sql: `${aliasText}.${this.col(value)}`,
          nullable: !op.bindings.every((binding) => binding.map.has(value)),
          type: 'id',
        },
      ]),
    );
    return {
      items: [
        inner(
          `(SELECT ${Predicate.isString(select) ? select : select.join(', ')} FROM (VALUES ${rows.join(', ')}) AS ${aliasText}_rows)`,
          aliasText,
        ),
      ],
      where: [],
      cols,
    };
  }

  leftJoin(op: Algebra.LeftJoin, graphCtx: GraphCtx, unit: Block): Block {
    if (isOpenPath(op.right)) return unsupported('An optional path between two variables');
    const left = this.op(op.left, graphCtx, unit);
    const right = this.op(op.right, graphCtx, unit);
    MutableHashMap.forEach(right.cols, (col, name) => {
      const leftNullable = Option.match(MutableHashMap.get(left.cols, name), {
        onNone: () => true,
        onSome: (value) => value.nullable,
      });
      if (isHidden(name) && leftNullable && !col.nullable) {
        unsupported('OPTIONAL graph-dependent pattern under GRAPH ?var');
      }
    });
    if (op.expression === undefined && isUnit(right)) return left;
    const block = this.anchored(left);
    const wrapped = this.wrap(right);
    const conds: Array<string> = [];
    const merged = MutableHashMap.fromIterable(block.cols);
    const out = MutableHashMap.fromIterable(block.cols);
    MutableHashMap.forEach(wrapped.cols, (cr, name) =>
      Option.match(MutableHashMap.get(block.cols, name), {
        onNone: () => {
          MutableHashMap.set(merged, name, cr);
          MutableHashMap.set(out, name, { ...cr, nullable: true });
        },
        onSome: (ca) => {
          const { cond, merged: col } = this.compat(ca, cr);
          conds.push(cond);
          MutableHashMap.set(merged, name, col);
          MutableHashMap.set(
            out,
            name,
            ca.nullable
              ? { sql: `COALESCE(${ca.sql}, ${cr.sql})`, nullable: true, type: ca.type }
              : ca,
          );
        },
      }),
    );
    if (op.expression !== undefined) {
      const ebvText = this.ebv(this.operand(op.expression, { cols: merged, graph: graphCtx }));
      if (ebvText !== 'TRUE') conds.push(ebvText);
    }
    const on = Array.isReadonlyArrayEmpty(conds) ? 'TRUE' : conds.join(' AND ');
    const [item] = wrapped.items;
    return {
      items: [...block.items, outer(item.source, item.alias, on)],
      where: block.where,
      cols: out,
    };
  }

  union(left: Block, right: Block): Block {
    const names = distinct([...MutableHashMap.keys(left.cols), ...MutableHashMap.keys(right.cols)]);
    const cols: ColTypes = MutableHashMap.empty();
    const types = MutableHashMap.empty<string, 'id' | 'int'>();
    names.forEach((name) => {
      const ca = MutableHashMap.get(left.cols, name);
      const cb = MutableHashMap.get(right.cols, name);
      if (Option.isSome(ca) && Option.isSome(cb) && ca.value.type !== cb.value.type) {
        unsupported('UNION of integer and term columns');
      }
      const nullable =
        Option.isNone(ca) || Option.isNone(cb) || ca.value.nullable || cb.value.nullable;
      if (isHidden(name) && nullable) {
        unsupported('UNION of graph-dependent and independent patterns under GRAPH ?var');
      }
      // `n` is a column of `a` or of `b`.
      const type = Option.isSome(ca) ? ca.value.type : Option.isSome(cb) ? cb.value.type : 'id';
      MutableHashMap.set(types, name, type);
      MutableHashMap.set(cols, name, { nullable, type });
    });
    const sql = `${this.render(left, names, { types })} UNION ALL ${this.render(right, names, { types })}`;
    return this.wrapSql(sql, cols);
  }

  minus(block: Block, second: Block): Block {
    const bNames = Array.fromIterable(MutableHashMap.keys(second.cols));
    const shared = bNames.filter((bName) => MutableHashMap.has(block.cols, bName));
    if (bNames.some((bName) => isHidden(bName) && !MutableHashMap.has(block.cols, bName))) {
      return unsupported('MINUS of a graph-dependent pattern under GRAPH ?var');
    }
    const overlap = shared.filter((name) => !isHidden(name));
    if (Array.isReadonlyArrayEmpty(overlap)) return block;
    const wrapped = this.wrap(second);
    const pairs = Array.filterMap(shared, (name): Result.Result<Shared, void> => {
      const left = MutableHashMap.get(block.cols, name);
      const right = MutableHashMap.get(wrapped.cols, name);
      return Option.isSome(left) && Option.isSome(right)
        ? Result.succeed({ name, left: left.value, right: right.value })
        : Result.failVoid;
    });
    const conds = pairs.map(({ left, right }) => this.compat(left, right).cond);
    const overlapCond = or(
      ...pairs
        .filter(({ name }) => !isHidden(name))
        .map(({ left, right }) =>
          and(
            left.nullable ? `${left.sql} IS NOT NULL` : true,
            right.nullable ? `${right.sql} IS NOT NULL` : true,
          ),
        ),
    );
    if (overlapCond === false) return block;
    if (overlapCond !== true) conds.push(overlapCond);
    const [item] = wrapped.items;
    return {
      ...block,
      where: [
        ...block.where,
        `NOT EXISTS (SELECT 1 FROM ${item.source} ${item.alias} WHERE ${conds.join(' AND ')})`,
      ],
    };
  }

  graph(op: Algebra.Graph, unit: Block): Block {
    const name = op.name;
    if (Term.isNamedNode(name)) {
      const id = this.idOf(name);
      const input = this.op(op.input, { kind: 'const', id }, unit);
      const named = this.context.dataset.namedGraphs;
      const cond =
        named === 'all'
          ? `(EXISTS (SELECT 1 FROM ${this.G} WHERE id = ${id}) OR EXISTS (SELECT 1 FROM ${this.Q} WHERE g = ${id}))`
          : named.some((node) => node.key === name.key)
            ? 'TRUE'
            : '1 = 0';
      return cond === 'TRUE' ? input : { ...input, where: [...input.where, cond] };
    }
    const hidden = `#${this.alias('g')}`;
    const body = this.op(op.input, { kind: 'var', hidden }, unit);
    const bound = MutableHashMap.get(body.cols, hidden);
    if (Option.isSome(bound) && bound.value.nullable) {
      return unsupported('Graph-independent solutions under GRAPH ?var');
    }
    const { input, gcol } = Option.match(bound, {
      onSome: (col): GraphInput => ({ input: body, gcol: col }),
      onNone: (): GraphInput => {
        const alias = this.alias('n');
        return {
          input: { ...body, items: [...body.items, inner(this.namedGraphsSource(), alias)] },
          gcol: { sql: `${alias}.g`, nullable: false, type: 'id' },
        };
      },
    });
    const cols = MutableHashMap.fromIterable(input.cols);
    MutableHashMap.remove(cols, hidden);
    const where = [...input.where];
    Option.match(MutableHashMap.get(cols, name.value), {
      onNone: () => undefined,
      onSome: (existing) => {
        where.push(this.compat(existing, gcol).cond);
      },
    });
    MutableHashMap.set(cols, name.value, gcol);
    return { items: input.items, where, cols };
  }

  group(op: Algebra.Group, graphCtx: GraphCtx, unit: Block): Block {
    if (graphCtx.kind === 'var') return unsupported('GROUP inside GRAPH ?var');
    const input = this.op(op.input, graphCtx, unit);
    const needed = MutableHashSet.empty<string>();
    const keyVars = op.keys.map((key): GroupKey => {
      const expression = key.expression;
      if (!Term.isVariable(expression)) return unsupported('Non-variable group key');
      const col = Option.getOrElse(MutableHashMap.get(input.cols, expression.value), () =>
        unsupported('Group key is never bound'),
      );
      MutableHashSet.add(needed, expression.value);
      return { source: expression.value, target: key.variable.value, col };
    });
    const aggs = op.aggregates.map(({ variable, aggregate }): Aggregate => {
      const expression = aggregate.expression;
      if (aggregate.name === 'COUNT') {
        if (expression === '*') {
          if (aggregate.distinct) return unsupported('COUNT(DISTINCT *)');
          return {
            target: variable.value,
            sql: () => 'COUNT(*)',
            col: { nullable: false, type: 'int' },
          };
        }
        if (!Term.isVariable(expression)) return unsupported('COUNT of an expression');
        const name = expression.value;
        if (!MutableHashMap.has(input.cols, name)) {
          return { target: variable.value, sql: () => '0', col: { nullable: false, type: 'int' } };
        }
        MutableHashSet.add(needed, name);
        return {
          target: variable.value,
          sql: (text) => `COUNT(${aggregate.distinct ? 'DISTINCT ' : ''}${text}.${this.col(name)})`,
          col: { nullable: false, type: 'int' },
        };
      }
      if (aggregate.name === 'SAMPLE' && Term.isVariable(expression)) {
        const name = expression.value;
        return Option.match(MutableHashMap.get(input.cols, name), {
          onNone: (): Aggregate => ({
            target: variable.value,
            sql: () => this.dialect.nullId,
            col: { nullable: true, type: 'id' },
          }),
          onSome: (col): Aggregate => {
            MutableHashSet.add(needed, name);
            return {
              target: variable.value,
              sql: (text) => `MIN(${text}.${this.col(name)})`,
              col: { nullable: true, type: col.type },
            };
          },
        });
      }
      return unsupported(`Aggregate ${aggregate.name}`);
    });
    const aliasText = this.alias('a');
    const cols: ColTypes = MutableHashMap.empty();
    const select = [
      ...keyVars.map((keyVar) => {
        const sql = `${aliasText}.${this.col(keyVar.source)} AS ${this.col(keyVar.target)}`;
        MutableHashMap.set(cols, keyVar.target, {
          nullable: keyVar.col.nullable,
          type: keyVar.col.type,
        });
        return sql;
      }),
      ...aggs.map((agg) => {
        const sql = `${agg.sql(aliasText)} AS ${this.col(agg.target)}`;
        MutableHashMap.set(cols, agg.target, agg.col);
        return sql;
      }),
    ];
    const innerSql = this.render(input, Array.fromIterable(needed));
    const groupBy = Array.isReadonlyArrayEmpty(keyVars)
      ? ''
      : ` GROUP BY ${distinct(keyVars.map((keyVar) => `${aliasText}.${this.col(keyVar.source)}`)).join(', ')}`;
    const sql = `SELECT ${Array.isReadonlyArrayEmpty(select) ? '1 AS one' : select.join(', ')} FROM (${innerSql}) ${aliasText}${groupBy}`;
    return this.wrapSql(sql, cols);
  }

  // --- expressions ------------------------------------------------------------

  /** The joined dictionary row of a term id expression, by the outermost filter that has it. */
  joined(id: string): Option.Option<string> {
    return Option.firstSomeOf(this.lookups.map((scope) => MutableHashMap.get(scope, id)));
  }

  /** A dictionary attribute of a term id expression. */
  attr(id: string, field: 'kind' | 'value' | 'datatype' | 'lang' | 'dir' | 'cls' | 'num'): string {
    const lookup = Option.match(this.joined(id), {
      onNone: () => `(SELECT ${field} FROM ${this.T} WHERE id = ${id})`,
      onSome: (alias) => `${alias}.${field}`,
    });
    if (MutableHashMap.isEmpty(this.locals) || MutableHashSet.has(this.stored, id)) return lookup;
    if (!this.localsKnown) return lookup;
    const branches = Array.fromIterable(MutableHashMap.values(this.locals)).map(
      ({ id: localId, term }) => {
        const row = Enc.encode(term, [0, 0, 0]);
        const litOfText = field === 'num' ? this.litOf(row.num) : this.lit(row[field]);
        // Typed values, so that the branches agree with the dictionary column.
        const typed =
          field === 'num'
            ? this.dialect.castDouble(litOfText)
            : field === 'kind' || field === 'cls'
              ? this.dialect.castInt(litOfText)
              : this.dialect.castText(litOfText);
        return `WHEN ${localId} THEN ${typed}`;
      },
    );
    return `(CASE WHEN ${id} < 0 THEN (CASE ${id} ${branches.join(' ')} END) ELSE ${lookup} END)`;
  }

  termOperand(id: string, nullable: boolean): Operand {
    return {
      tag: 'term',
      classes: Option.none(),
      isNull: nullable ? secondCallback(`${id} IS NULL`) : firstCallback(false),
      cls: secondCallback(this.attr(id, 'cls')),
      kind: secondCallback(this.attr(id, 'kind')),
      value: secondCallback(this.attr(id, 'value')),
      datatype: secondCallback(this.attr(id, 'datatype')),
      lang: secondCallback(this.attr(id, 'lang')),
      dir: secondCallback(this.attr(id, 'dir')),
      num: secondCallback(this.attr(id, 'num')),
      id: secondCallback(id),
    };
  }

  constOperand(constant: Term.GroundTerm): Operand {
    const { cls, num } = Enc.classify(constant);
    const base = {
      tag: 'const' as const,
      classes: Option.some([cls]),
      isNull: firstCallback(false),
      cls: firstCallback(cls),
      num: SO(num),
      id: firstCallback(this.idOf(constant)),
      term: constant,
    };
    return Match.value(constant).pipe(
      Match.withReturnType<Operand>(),
      Match.tag('NamedNode', 'BlankNode', (term) => ({
        ...base,
        kind: firstCallback(Term.isNamedNode(term) ? Enc.Kind.NamedNode : Enc.Kind.BlankNode),
        value: firstCallback(term.value),
        datatype: firstCallback(''),
        lang: firstCallback(''),
        dir: firstCallback(''),
      })),
      Match.tag('Literal', (term) => ({
        ...base,
        kind: firstCallback(Enc.Kind.Literal),
        value: firstCallback(term.value),
        datatype: firstCallback(term.datatype.value),
        lang: firstCallback(term.language),
        dir: firstCallback(Option.getOrElse(term.direction, () => '')),
      })),
      Match.tag('Triple', () => ({
        ...base,
        kind: firstCallback(Enc.Kind.Triple),
        value: SNULL,
        datatype: firstCallback(''),
        lang: firstCallback(''),
        dir: firstCallback(''),
      })),
      Match.exhaustive,
    );
  }

  intOperand(sql: string, nullable: boolean): Operand {
    return {
      tag: 'int',
      classes: Option.some([Enc.Cls.SafeNumber]),
      isNull: nullable ? secondCallback(`${sql} IS NULL`) : firstCallback(false),
      cls: firstCallback(Enc.Cls.SafeNumber),
      kind: firstCallback(Enc.Kind.Literal),
      value: secondCallback(this.dialect.castText(sql)),
      datatype: firstCallback(`${XSD}integer`),
      lang: firstCallback(''),
      dir: firstCallback(''),
      num: secondCallback(sql),
    };
  }

  strOperand(sql: string): Operand {
    return {
      tag: 'str',
      classes: Option.some([Enc.Cls.String]),
      isNull: secondCallback(`${sql} IS NULL`),
      cls: firstCallback(Enc.Cls.String),
      kind: firstCallback(Enc.Kind.Literal),
      value: secondCallback(sql),
      datatype: firstCallback(Term.XSD_STRING),
      lang: firstCallback(''),
      dir: firstCallback(''),
      num: SNULL,
    };
  }

  boolOperand(sql: string): Operand {
    if (sql === 'TRUE' || sql === 'FALSE') return this.constOperand(sql === 'TRUE' ? TRUE : FALSE);
    return {
      tag: 'bool',
      classes: Option.some([Enc.Cls.Boolean]),
      isNull: secondCallback(`${sql} IS NULL`),
      cls: firstCallback(Enc.Cls.Boolean),
      kind: firstCallback(Enc.Kind.Literal),
      value: secondCallback(`(CASE WHEN ${sql} THEN 'true' WHEN NOT ${sql} THEN 'false' END)`),
      datatype: firstCallback(`${XSD}boolean`),
      lang: firstCallback(''),
      dir: firstCallback(''),
      num: secondCallback(`(CASE WHEN ${sql} THEN 1 WHEN NOT ${sql} THEN 0 END)`),
      bool: sql,
    };
  }

  iriOperand(sql: string): Operand {
    return {
      tag: 'iri',
      classes: Option.some([Enc.Cls.Resource]),
      isNull: secondCallback(`${sql} IS NULL`),
      cls: firstCallback(Enc.Cls.Resource),
      kind: firstCallback(Enc.Kind.NamedNode),
      value: secondCallback(sql),
      datatype: firstCallback(''),
      lang: firstCallback(''),
      dir: firstCallback(''),
      num: SNULL,
    };
  }

  readonly NULL: Operand = {
    tag: 'null',
    classes: Option.some([]),
    isNull: firstCallback(true),
    cls: SNULL,
    kind: SNULL,
    value: SNULL,
    datatype: SNULL,
    lang: SNULL,
    dir: SNULL,
    num: SNULL,
  };

  /** A term-valued expression as a column (for `BIND`). */
  termValued(operand: Operand): Col {
    return Match.value(operand).pipe(
      Match.withReturnType<Col>(),
      Match.when({ tag: 'term' }, (options) => ({
        sql: this.f(options.id),
        nullable: !isStaticValue(options.isNull, false),
        type: 'id',
      })),
      Match.when({ tag: 'const' }, (options) => ({
        sql: String(this.idOf(options.term)),
        nullable: false,
        type: 'id',
      })),
      Match.when({ tag: 'int' }, (options) => ({
        sql: this.f(options.num),
        nullable: !isStaticValue(options.isNull, false),
        type: 'int',
      })),
      Match.when({ tag: 'bool' }, (options) => ({
        sql: `(CASE WHEN ${options.bool} THEN ${this.idOf(TRUE)} WHEN NOT ${options.bool} THEN ${this.idOf(FALSE)} END)`,
        nullable: true,
        type: 'id',
      })),
      Match.when({ tag: 'null' }, () => ({ sql: this.dialect.nullId, nullable: true, type: 'id' })),
      Match.orElse(() => unsupported('Expression value is not a stored term')),
    );
  }

  /** Compiles an expression to an operand. */
  operand(expr: Algebra.Expression, env: Env): Operand {
    return Match.value(expr).pipe(
      Match.tag('Variable', (variable) =>
        Option.match(MutableHashMap.get(env.cols, variable.value), {
          onNone: () => this.NULL,
          onSome: (col) =>
            col.type === 'int'
              ? this.intOperand(col.sql, col.nullable)
              : this.termOperand(col.sql, col.nullable),
        }),
      ),
      Match.tag('NamedNode', 'Literal', (entry) => this.constOperand(entry)),
      Match.tag('BlankNode', () => unsupported('Blank node in an expression')),
      Match.tag('Triple', (triple) =>
        isGroundTriple(triple)
          ? this.constOperand(triple)
          : unsupported('Triple term pattern in an expression'),
      ),
      Match.tag('FunctionCall', (functionCallExpression) =>
        unsupported(`Function <${functionCallExpression.function.value}>`),
      ),
      Match.tag('Exists', (existsExpression) =>
        this.boolOperand(this.exists(existsExpression, env)),
      ),
      Match.tag('Operation', (operationExpression) => this.operation(operationExpression, env)),
      Match.exhaustive,
    );
  }

  operation(expr: Algebra.OperationExpression, env: Env): Operand {
    const args = expr.args;
    const arg = (index: number) =>
      Option.match(Array.get(args, index), {
        onNone: () => unsupported(`Operator ${expr.operator} without argument ${index + 1}`),
        onSome: (expression) => this.operand(expression, env),
      });
    const bool = (sql: string) => this.boolOperand(sql);
    return Match.value(expr)
      .pipe(
        Match.when({ operator: '&&' }, () => bool(`(${this.ebv(arg(0))} AND ${this.ebv(arg(1))})`)),
        Match.when({ operator: '||' }, () => bool(`(${this.ebv(arg(0))} OR ${this.ebv(arg(1))})`)),
        Match.when({ operator: '!' }, () => bool(`(NOT ${this.ebv(arg(0))})`)),
        Match.when({ operator: '=' }, () => bool(this.equals(arg(0), arg(1)))),
        Match.when({ operator: '!=' }, () => bool(`(NOT ${this.equals(arg(0), arg(1))})`)),
        Match.when({ operator: Match.is('<', '>', '<=', '>=') }, (operation) =>
          bool(this.compare(arg(0), arg(1), operation.operator)),
        ),
        Match.when({ operator: Match.is('IN', 'NOT IN') }, (operation) => {
          const value = arg(0);
          const tests = args.slice(1).map((_, index) => this.equals(value, arg(index + 1)));
          const any = Array.isReadonlyArrayEmpty(tests) ? 'FALSE' : `(${tests.join(' OR ')})`;
          return bool(operation.operator === 'IN' ? any : `(NOT ${any})`);
        }),
        Match.when({ operator: 'BOUND' }, () => {
          const expression = args[0];
          if (!Term.isVariable(expression)) return unsupported('BOUND of a non-variable');
          return bool(
            Option.match(MutableHashMap.get(env.cols, expression.value), {
              onNone: () => 'FALSE',
              onSome: (col) => (col.nullable ? `(${col.sql} IS NOT NULL)` : 'TRUE'),
            }),
          );
        }),
        Match.when({ operator: 'SAMETERM' }, () => {
          const firstOperand = arg(0);
          const secondOperand = arg(1);
          if (firstOperand.tag === 'null' || secondOperand.tag === 'null') return bool('NULL');
          const ia = operandId(firstOperand);
          const ib = operandId(secondOperand);
          if (Option.isNone(ia) || Option.isNone(ib)) {
            return unsupported('sameTerm of computed values');
          }
          return bool(`(${this.f(ia.value)} = ${this.f(ib.value)})`);
        }),
        Match.when({ operator: Match.is('ISIRI', 'ISURI') }, () =>
          bool(this.kindTest(arg(0), Enc.Kind.NamedNode)),
        ),
        Match.when({ operator: 'ISBLANK' }, () => bool(this.kindTest(arg(0), Enc.Kind.BlankNode))),
        Match.when({ operator: 'ISLITERAL' }, () => bool(this.kindTest(arg(0), Enc.Kind.Literal))),
        Match.when({ operator: 'ISTRIPLE' }, () => bool(this.kindTest(arg(0), Enc.Kind.Triple))),
        Match.when({ operator: 'ISNUMERIC' }, () => {
          const operand = arg(0);
          return bool(this.guard(operand, condSql(this.clsIn(operand, [1, 2, 3, 8, 11]))));
        }),
        Match.when({ operator: 'HASLANG' }, () => {
          const operand = arg(0);
          return bool(this.guard(operand, condSql(this.clsIn(operand, [Enc.Cls.LangString]))));
        }),
        Match.when({ operator: 'HASLANGDIR' }, () => {
          const operand = arg(0);
          return bool(
            this.guard(
              operand,
              condSql(
                and(
                  this.clsIn(operand, [Enc.Cls.LangString]),
                  this.ne(operand.dir, firstCallback('')),
                ),
              ),
            ),
          );
        }),
        Match.when({ operator: 'STR' }, () => {
          const operand = arg(0);
          if (operand.tag === 'const') {
            const term = operand.term;
            if (Term.isNamedNode(term) || Term.isLiteral(term)) {
              return this.constOperand(Term.literal(term.value));
            }
            return this.NULL;
          }
          if (operand.tag === 'str' || operand.tag === 'null') return operand;
          return this.strOperand(
            caseOf(
              [
                [this.isNullC(operand), 'NULL'],
                [
                  or(
                    this.eqC(operand.kind, Enc.Kind.NamedNode),
                    this.eqC(operand.kind, Enc.Kind.Literal),
                  ),
                  this.f(operand.value),
                ],
              ],
              'NULL',
            ),
          );
        }),
        Match.when({ operator: 'LANG' }, () => {
          const operand = arg(0);
          if (operand.tag === 'const') {
            const term = operand.term;
            return Term.isLiteral(term)
              ? this.constOperand(Term.literal(term.language))
              : this.NULL;
          }
          if (operand.tag === 'null') return operand;
          return this.strOperand(
            caseOf(
              [
                [this.isNullC(operand), 'NULL'],
                [this.eqC(operand.kind, Enc.Kind.Literal), this.f(operand.lang)],
              ],
              'NULL',
            ),
          );
        }),
      )
      .pipe(
        Match.when({ operator: 'DATATYPE' }, () => {
          const operand = arg(0);
          if (operand.tag === 'const') {
            const term = operand.term;
            return Term.isLiteral(term) ? this.constOperand(term.datatype) : this.NULL;
          }
          if (operand.tag === 'null') return operand;
          return this.iriOperand(
            caseOf(
              [
                [this.isNullC(operand), 'NULL'],
                [this.eqC(operand.kind, Enc.Kind.Literal), this.f(operand.datatype)],
              ],
              'NULL',
            ),
          );
        }),
        Match.when({ operator: 'STRLEN' }, () => {
          const operand = arg(0);
          if (operand.tag === 'null') return operand;
          return this.intOperand(
            caseOf(
              [
                [
                  this.clsIn(operand, [Enc.Cls.String, Enc.Cls.LangString]),
                  this.dialect.length(this.f(operand.value)),
                ],
              ],
              'NULL',
            ),
            true,
          );
        }),
        Match.when({ operator: Match.is('STRSTARTS', 'STRENDS', 'CONTAINS') }, (operation) => {
          const firstOperand = arg(0);
          const secondOperand = arg(1);
          const fn =
            operation.operator === 'STRSTARTS'
              ? this.dialect.startsWith
              : operation.operator === 'STRENDS'
                ? this.dialect.endsWith
                : this.dialect.contains;
          const strings = [Enc.Cls.String, Enc.Cls.LangString];
          const ok = and(
            this.clsIn(firstOperand, strings),
            this.clsIn(secondOperand, strings),
            or(
              this.clsIn(secondOperand, [Enc.Cls.String]),
              and(
                this.eqFF(firstOperand.lang, secondOperand.lang),
                this.eqFF(firstOperand.dir, secondOperand.dir),
              ),
            ),
          );
          return bool(
            caseOf([[ok, fn(this.f(firstOperand.value), this.f(secondOperand.value))]], 'NULL'),
          );
        }),
        Match.when({ operator: 'LANGMATCHES' }, () => {
          const firstOperand = arg(0);
          const secondOperand = arg(1);
          if (secondOperand.tag !== 'const')
            return unsupported('LANGMATCHES with a non-constant range');
          const range = secondOperand.term;
          if (!Term.isLiteral(range) || Enc.classify(range).cls !== Enc.Cls.String) {
            return bool('NULL');
          }
          if (!/^[\x00-\x7f]*$/.test(range.value)) return unsupported('Non-ASCII language range');
          const lowerCase = range.value.toLowerCase();
          const tag = `lower(${this.f(firstOperand.value)})`;
          const test =
            lowerCase === '*'
              ? `(${this.f(firstOperand.value)} <> '')`
              : `(${tag} = ${this.lit(lowerCase)} OR ${this.dialect.startsWith(tag, this.lit(`${lowerCase}-`))})`;
          return bool(caseOf([[this.clsIn(firstOperand, [Enc.Cls.String]), test]], 'NULL'));
        }),
        Match.when({ operator: 'IF' }, () => {
          const ebvText = this.ebv(arg(0));
          const firstOperand = arg(1);
          const secondOperand = arg(2);
          const ca = this.termValued(firstOperand);
          const cb = this.termValued(secondOperand);
          if (ca.type !== cb.type) return unsupported('IF of integer and term values');
          const sql = `(CASE WHEN ${ebvText} THEN ${ca.sql} WHEN NOT ${ebvText} THEN ${cb.sql} END)`;
          return ca.type === 'int' ? this.intOperand(sql, true) : this.termOperand(sql, true);
        }),
        Match.when({ operator: 'COALESCE' }, () => {
          const parts = args
            .map((_, index) => arg(index))
            .filter((operand) => operand.tag !== 'null');
          if (!Array.isReadonlyArrayNonEmpty(parts)) return this.NULL;
          const cols = Array.map(parts, (part) => this.termValued(part));
          const [first, ...rest] = cols;
          const type = first.type;
          if (rest.some((col) => col.type !== type)) {
            return unsupported('COALESCE of integer and term values');
          }
          const sql = Array.isReadonlyArrayEmpty(rest)
            ? first.sql
            : `COALESCE(${cols.map((col) => col.sql).join(', ')})`;
          const nullable = cols.every((col) => col.nullable);
          return type === 'int' ? this.intOperand(sql, nullable) : this.termOperand(sql, nullable);
        }),
        Match.orElse((operationExpression) =>
          unsupported(`Operator ${operationExpression.operator}`),
        ),
      );
  }

  // --- conditions -------------------------------------------------------------

  isNullC(operand: Operand): C {
    return isStatic(operand.isNull)
      ? Option.exists(operand.isNull.s, (scalar) => scalar === true)
      : operand.isNull.q;
  }

  eqC(field: F, scalar: Scalar): C {
    if (isStatic(field)) return Option.exists(field.s, (state) => state === scalar);
    return `${field.q} = ${this.lit(scalar)}`;
  }

  clsIn(operand: Operand, classes: ReadonlyArray<number>): C {
    const cls = operand.cls;
    if (isStatic(cls))
      return Option.exists(
        cls.s,
        (scalar) => Predicate.isNumber(scalar) && classes.includes(scalar),
      );
    return classes.length === 1
      ? `${cls.q} = ${classes[0]}`
      : `${cls.q} IN (${classes.join(', ')})`;
  }

  eqFF(left: F, right: F): C {
    if (isStatic(left) && isStatic(right)) return Equal.equals(left.s, right.s);
    return `${this.f(left)} = ${this.f(right)}`;
  }

  ne(left: F, right: F): C {
    if (isStatic(left) && isStatic(right)) return !Equal.equals(left.s, right.s);
    return `${this.f(left)} <> ${this.f(right)}`;
  }

  /** `NULL` if the operand is unbound, otherwise the test. */
  guard(operand: Operand, test: string): string {
    return caseOf([[this.isNullC(operand), 'NULL']], test);
  }

  kindTest(operand: Operand, kind: number): string {
    return this.guard(operand, condSql(this.eqC(operand.kind, kind)));
  }

  /** Records the class combinations of a comparison that SQL cannot evaluate exactly. */
  risk(
    pairs: ReadonlyArray<readonly [number, number]>,
    firstOperand: Operand,
    secondOperand: Operand,
    handled: MutableHashSet.MutableHashSet<string> = MutableHashSet.empty(),
  ): void {
    const possible = (operand: Operand, code: number) =>
      Option.match(operand.classes, {
        onNone: () => true,
        onSome: (classes) => classes.includes(code),
      });
    pairs.forEach(([xValue, yValue]) => {
      const orders: ReadonlyArray<readonly [number, number]> =
        xValue === yValue
          ? [[xValue, yValue]]
          : [
              [xValue, yValue],
              [yValue, xValue],
            ];
      orders.forEach(([position, quotient]) => {
        if (
          !possible(firstOperand, position) ||
          !possible(secondOperand, quotient) ||
          MutableHashSet.has(handled, `${position},${quotient}`)
        )
          return;
        const risk: Risk = {
          a: position,
          aStatic: Option.isSome(firstOperand.classes),
          b: quotient,
          bStatic: Option.isSome(secondOperand.classes),
        };
        if (risk.aStatic && risk.bStatic)
          unsupported('Comparison that SQL cannot evaluate exactly');
        this.risks.push(risk);
      });
    });
  }

  /**
   * Exact comparisons of a float-or-double term with a numeric constant,
   * following SPARQL's type promotion (integers and decimals are promoted to
   * float, floats to double). Returns the branches and the class pairs they
   * handle.
   */
  promoted(firstOperand: Operand, secondOperand: Operand, op: string): Promotions {
    const branches: Array<readonly [C, string]> = [];
    const handled = MutableHashSet.empty<string>();
    const one = (operand: Operand, current: Operand, flip: boolean) => {
      if (current.tag !== 'const' || operand.tag === 'const') return;
      const value = staticNumber(current.num);
      const constClass = staticNumber(current.cls);
      if (Option.isNone(value) || Option.isNone(constClass)) return;
      const valueValue = value.value;
      const cc = constClass.value;
      const add = (cls: number, count: number) => {
        if (!Number.isFinite(count)) return;
        const cmp = flip
          ? `${this.lit(count)} ${op} ${this.f(operand.num)}`
          : `${this.f(operand.num)} ${op} ${this.lit(count)}`;
        branches.push([this.clsIn(operand, [cls]), cmp]);
        MutableHashSet.add(handled, flip ? `${cc},${cls}` : `${cls},${cc}`);
      };
      if (cc === Enc.Cls.SafeNumber) add(Enc.Cls.Float, Math.fround(valueValue));
      else if (cc === Enc.Cls.Double) add(Enc.Cls.Float, valueValue);
      else if (cc === Enc.Cls.Float) add(Enc.Cls.Double, valueValue);
    };
    one(firstOperand, secondOperand, false);
    one(secondOperand, firstOperand, true);
    return { branches, handled };
  }

  /**
   * The branches comparing two numbers of the same SQL-comparable kind
   * (integers, decimals and doubles together; floats with floats) by `num`.
   */
  numericBranches(
    firstOperand: Operand,
    secondOperand: Operand,
    num: string,
  ): Array<readonly [C, string]> {
    return [
      [and(this.clsIn(firstOperand, [1, 2]), this.clsIn(secondOperand, [1, 2])), num],
      [and(this.clsIn(firstOperand, [3]), this.clsIn(secondOperand, [3])), num],
    ];
  }

  /** SPARQL `=` (value equality, with errors as `NULL`). */
  equals(left: Operand, right: Operand): string {
    if (left.tag === 'null' || right.tag === 'null') return 'NULL';
    if (left.tag === 'const' && right.tag === 'const') {
      const result = Expression.equals(left.term, right.term);
      return Result.isSuccess(result) ? (result.success ? 'TRUE' : 'FALSE') : 'NULL';
    }
    const promoted = this.promoted(left, right, '=');
    this.risk(RISK_EQUAL, left, right, promoted.handled);
    const ia = operandId(left);
    const ib = operandId(right);
    const bothIds = Option.isSome(ia) && Option.isSome(ib);
    const sameId: C =
      Option.isSome(ia) && Option.isSome(ib) ? this.eqFF(ia.value, ib.value) : false;
    const num = `${this.f(left.num)} = ${this.f(right.num)}`;
    return caseOf(
      [
        [or(this.isNullC(left), this.isNullC(right)), 'NULL'],
        [sameId, 'TRUE'],
        ...promoted.branches,
        ...this.numericBranches(left, right, num),
        [and(this.clsIn(left, [6]), this.clsIn(right, [6])), num],
        [
          and(this.clsIn(left, [4]), this.clsIn(right, [4])),
          `${this.f(left.value)} = ${this.f(right.value)}`,
        ],
        [
          and(this.clsIn(left, [0]), this.clsIn(right, [0])),
          bothIds
            ? 'FALSE'
            : condSql(and(this.eqFF(left.kind, right.kind), this.eqFF(left.value, right.value))),
        ],
        [or(this.clsIn(left, [0, 10]), this.clsIn(right, [0, 10])), 'FALSE'],
        [or(this.clsIn(left, [5]), this.clsIn(right, [5])), 'FALSE'],
        [
          and(
            this.clsIn(left, Enc.WELL_FORMED_KNOWN),
            this.clsIn(right, Enc.WELL_FORMED_KNOWN),
            this.ne(left.datatype, right.datatype),
          ),
          'FALSE',
        ],
      ],
      'NULL',
    );
  }

  /** SPARQL `<`, `>`, `<=`, `>=`. */
  compare(firstOperand: Operand, secondOperand: Operand, op: '<' | '>' | '<=' | '>='): string {
    if (firstOperand.tag === 'null' || secondOperand.tag === 'null') return 'NULL';
    const promoted = this.promoted(firstOperand, secondOperand, op);
    this.risk(RISK_ORDER, firstOperand, secondOperand, promoted.handled);
    const num = `${this.f(firstOperand.num)} ${op} ${this.f(secondOperand.num)}`;
    const str = `${this.dialect.binary(this.f(firstOperand.value))} ${op} ${this.dialect.binary(this.f(secondOperand.value))}`;
    return caseOf(
      [
        [or(this.isNullC(firstOperand), this.isNullC(secondOperand)), 'NULL'],
        ...promoted.branches,
        ...this.numericBranches(firstOperand, secondOperand, num),
        [and(this.clsIn(firstOperand, [4]), this.clsIn(secondOperand, [4])), str],
        [
          and(
            this.clsIn(firstOperand, [5]),
            this.clsIn(secondOperand, [5]),
            this.eqFF(firstOperand.lang, secondOperand.lang),
            this.eqFF(firstOperand.dir, secondOperand.dir),
          ),
          str,
        ],
        [and(this.clsIn(firstOperand, [6]), this.clsIn(secondOperand, [6])), num],
      ],
      'NULL',
    );
  }

  /** The effective boolean value (SQL boolean, `NULL` = error). */
  ebv(operand: Operand): string {
    return Match.value(operand).pipe(
      Match.when({ tag: 'bool' }, (options) => options.bool),
      Match.when({ tag: Match.is('null', 'iri') }, () => 'NULL'),
      Match.when({ tag: 'const' }, (options) => {
        const result = Expression.effectiveBooleanValue(options.term);
        return Result.isSuccess(result) ? (result.success ? 'TRUE' : 'FALSE') : 'NULL';
      }),
      Match.when({ tag: 'int' }, (options) => `(${this.f(options.num)} <> 0)`),
      Match.when({ tag: 'str' }, (options) => `(${this.f(options.value)} <> '')`),
      Match.when({ tag: 'term' }, (options) => {
        const num = `${this.f(options.num)} <> 0`;
        const value = this.f(options.value);
        return caseOf(
          [
            [this.clsIn(options, [6, 1, 2, 3]), num],
            [this.clsIn(options, [4]), `${value} <> ''`],
            [this.clsIn(options, [8]), this.dialect.hasNonZeroDigit(value)],
            [this.clsIn(options, [11]), `${value} <> 'NaN'`],
            [this.clsIn(options, [12]), 'FALSE'],
          ],
          'NULL',
        );
      }),
      Match.exhaustive,
    );
  }

  /** `EXISTS` / `NOT EXISTS` as a correlated subquery. */
  exists(existsExpression: Algebra.ExistsExpression, env: Env): string {
    const context: Block = { items: [], where: [], cols: env.cols };
    const body = this.op(existsExpression.input, env.graph, context);
    const where = [...body.where];
    if (env.graph.kind === 'var') {
      const hidden = env.graph.hidden;
      const ic = MutableHashMap.get(body.cols, hidden);
      const oc = MutableHashMap.get(env.cols, hidden);
      if (Option.isSome(ic)) {
        if (Option.isNone(oc) || oc.value.nullable) {
          return unsupported('EXISTS in a graph-independent pattern');
        }
        if (ic.value.sql !== oc.value.sql) where.push(`${ic.value.sql} = ${oc.value.sql}`);
      }
    }
    const sql = `EXISTS (SELECT 1${this.from(body.items)}${this.whereClause(where)})`;
    return existsExpression.negated ? `(NOT ${sql})` : sql;
  }
}

// -----------------------------------------------------------------------------
// Entry points
// -----------------------------------------------------------------------------

const compileOnce = (
  op: Algebra.Operation,
  context: TranslationContext,
  resolve: (term: Term.GroundTerm) => Option.Option<number>,
  locals: Locals,
  localsKnown: boolean,
): CompiledQuery => {
  const compiler = new Compiler(context, resolve, locals, localsKnown);
  const graphCtx: GraphCtx = Predicate.isTagged(context.activeGraph, 'NamedGraph')
    ? { kind: 'const', id: compiler.idOf(context.activeGraph.graph) }
    : { kind: 'default' };
  const block = compiler.op(op, graphCtx, EMPTY);
  const visible = Array.fromIterable(block.cols).filter(([name]) => !isHidden(name));
  const names = visible.map(([name]) => name);
  const marked = compiler.sliced.get(block) ?? compiler.render(block, names);
  // Number the parameters in order of use (fragments of discarded branches
  // may have allocated parameters that are not used).
  const params: Array<unknown> = [];
  const numbering = MutableHashMap.empty<string, number>();
  const sql = marked.replace(/\ue000(\d+)\ue000/g, (_, id: string) => {
    if (context.dialect.anonymousParameters) {
      params.push(compiler.params[Number(id) - 1]);
      return context.dialect.placeholder(params.length);
    }
    const orElse = Option.getOrElse(MutableHashMap.get(numbering, id), () => {
      params.push(compiler.params[Number(id) - 1]);
      MutableHashMap.set(numbering, id, params.length);
      return params.length;
    });
    return context.dialect.placeholder(orElse);
  });
  const byId = HashMap.fromIterable(
    Array.fromIterable(MutableHashMap.values(locals)).map(({ id, term }) => [id, term] as const),
  );
  return {
    sql,
    params,
    columns: visible.map(([variable, { type }]) => ({ variable, type })),
    locals: byId,
    localClasses: HashSet.fromIterable(compiler.localClasses),
    risks: compiler.risks,
  };
};

/**
 * Translates an algebra tree to SQL. `resolve` gives the dictionary ids of
 * constant terms (see `constants`); terms it does not know get query-local
 * ids. Fails with a reason if the tree is not translatable.
 *
 * @since 0.1.0
 * @category compilation
 */
export const compile = (
  op: Algebra.Operation,
  context: TranslationContext,
  resolve: (term: Term.GroundTerm) => number | undefined,
): Result.Result<CompiledQuery, string> => {
  const resolveId = (term: Term.GroundTerm) => Option.fromNullishOr(resolve(term));
  return Result.try({
    try: () => {
      const locals: Locals = MutableHashMap.empty();
      const first = compileOnce(op, context, resolveId, locals, false);
      if (MutableHashMap.isEmpty(locals)) return first;
      // Second pass: dictionary attributes of query-local terms are inlined.
      return compileOnce(op, context, resolveId, locals, true);
    },
    // An `Unsupported` is the expected failure; anything else is a defect and
    // keeps propagating.
    catch: (err) => {
      if (err instanceof Unsupported) return err.reason;
      throw err;
    },
  });
};

/**
 * Whether an algebra tree is translatable to SQL (independent of the data).
 *
 * @since 0.1.0
 * @category compilation
 */
export const supports = (op: Algebra.Operation, context: TranslationContext): boolean =>
  Result.isSuccess(compile(op, context, () => undefined));

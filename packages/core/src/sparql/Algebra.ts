/**
 * The SPARQL algebra (SPARQL 1.1 §18): the operator tree that queries are
 * translated to and that the engine (or a storage backend) evaluates.
 *
 * Operators are plain immutable objects discriminated by `_tag`. Blank nodes
 * of query patterns are replaced by internal variables (whose names start
 * with `@` and therefore cannot clash with user variables); aggregates are
 * computed by `Group` nodes and referenced through internal variables.
 *
 * Storage backends that evaluate (parts of) the algebra natively — such as a
 * SQL backend translating SPARQL to SQL — pattern-match on these types; see
 * `Store.QueryCapability`.
 *
 * @since 0.1.0
 */
import * as Term from '../Term.ts';
import type * as Ast from './Ast.ts';
import type { Bindings } from './Bindings.ts';
import * as Array from 'effect/Array';
import * as HashSet from 'effect/HashSet';
import * as Match from 'effect/Match';
import * as StringMap from './internal/stringMap.ts';

// -----------------------------------------------------------------------------
// Expressions
// -----------------------------------------------------------------------------

/**
 * An algebra expression: like `Ast.Expression`, but `EXISTS` patterns are
 * translated to algebra and aggregates have been replaced by variables.
 *
 * @since 0.1.0
 * @category models
 */
export type Expression =
  | Term.Variable
  | Term.NamedNode
  | Term.Literal
  | Term.BlankNode
  | Term.Triple<any, any, any>
  | OperationExpression
  | FunctionCallExpression
  | ExistsExpression;

/**
 * @since 0.1.0
 * @category models
 */
export interface OperationExpression {
  readonly _tag: 'Operation';
  readonly operator: Ast.Operator;
  readonly args: ReadonlyArray<Expression>;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface FunctionCallExpression {
  readonly _tag: 'FunctionCall';
  readonly function: Term.NamedNode;
  readonly args: ReadonlyArray<Expression>;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface ExistsExpression {
  readonly _tag: 'Exists';
  readonly negated: boolean;
  readonly input: Operation;
}

/**
 * An aggregate computed by a `Group` operator.
 *
 * @since 0.1.0
 * @category models
 */
export interface Aggregate {
  readonly name: Ast.AggregateName;
  readonly distinct: boolean;
  readonly expression: Expression | '*';
  readonly separator?: string | undefined;
}

// -----------------------------------------------------------------------------
// Operators
// -----------------------------------------------------------------------------

/**
 * An algebra operator.
 *
 * @since 0.1.0
 * @category models
 */
export type Operation =
  | Bgp
  | Path
  | Join
  | LeftJoin
  | Filter
  | Union
  | Graph
  | Extend
  | Minus
  | Group
  | OrderBy
  | Project
  | Distinct
  | Reduced
  | Slice
  | Values
  | Service;

/**
 * A basic graph pattern. The empty BGP is the join identity (one empty
 * solution).
 *
 * @since 0.1.0
 * @category models
 */
export interface Bgp {
  readonly _tag: 'Bgp';
  readonly patterns: ReadonlyArray<Ast.TriplePattern>;
}

/**
 * A property path pattern that could not be expanded to triple patterns.
 *
 * @since 0.1.0
 * @category models
 */
export interface Path {
  readonly _tag: 'Path';
  readonly subject: Ast.TermPattern;
  readonly path: Ast.Path;
  readonly object: Ast.TermPattern;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface Join {
  readonly _tag: 'Join';
  readonly left: Operation;
  readonly right: Operation;
}

/**
 * `OPTIONAL`, with the filter of the optional group as `expression`.
 *
 * @since 0.1.0
 * @category models
 */
export interface LeftJoin {
  readonly _tag: 'LeftJoin';
  readonly left: Operation;
  readonly right: Operation;
  readonly expression?: Expression | undefined;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface Filter {
  readonly _tag: 'Filter';
  readonly expression: Expression;
  readonly input: Operation;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface Union {
  readonly _tag: 'Union';
  readonly left: Operation;
  readonly right: Operation;
}

/**
 * Evaluates `input` against a named graph (`GRAPH`).
 *
 * @since 0.1.0
 * @category models
 */
export interface Graph {
  readonly _tag: 'Graph';
  readonly name: Term.NamedNode | Term.Variable;
  readonly input: Operation;
}

/**
 * Binds `variable` to the value of `expression` (`BIND` and select
 * expressions).
 *
 * @since 0.1.0
 * @category models
 */
export interface Extend {
  readonly _tag: 'Extend';
  readonly input: Operation;
  readonly variable: Term.Variable;
  readonly expression: Expression;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface Minus {
  readonly _tag: 'Minus';
  readonly left: Operation;
  readonly right: Operation;
}

/**
 * A group key: the grouping expression and the variable it is bound to.
 *
 * @since 0.1.0
 * @category models
 */
export interface GroupKey {
  readonly expression: Expression;
  readonly variable: Term.Variable;
}

/**
 * Grouping and aggregation (`Group` + `AggregateJoin`). Each output solution
 * binds the key variables and the aggregate variables of one group. With no
 * keys, all solutions form one group (which exists even if there are no
 * solutions).
 *
 * @since 0.1.0
 * @category models
 */
export interface Group {
  readonly _tag: 'Group';
  readonly input: Operation;
  readonly keys: ReadonlyArray<GroupKey>;
  readonly aggregates: ReadonlyArray<{
    readonly variable: Term.Variable;
    readonly aggregate: Aggregate;
  }>;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface OrderCondition {
  readonly expression: Expression;
  readonly descending: boolean;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface OrderBy {
  readonly _tag: 'OrderBy';
  readonly input: Operation;
  readonly conditions: ReadonlyArray<OrderCondition>;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface Project {
  readonly _tag: 'Project';
  readonly input: Operation;
  readonly variables: ReadonlyArray<Term.Variable>;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface Distinct {
  readonly _tag: 'Distinct';
  readonly input: Operation;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface Reduced {
  readonly _tag: 'Reduced';
  readonly input: Operation;
}

/**
 * `OFFSET` / `LIMIT`.
 *
 * @since 0.1.0
 * @category models
 */
export interface Slice {
  readonly _tag: 'Slice';
  readonly input: Operation;
  readonly offset: number;
  readonly limit?: number | undefined;
}

/**
 * Inline data (`VALUES`).
 *
 * @since 0.1.0
 * @category models
 */
export interface Values {
  readonly _tag: 'Values';
  readonly variables: ReadonlyArray<Term.Variable>;
  readonly bindings: ReadonlyArray<Bindings>;
}

/**
 * A federated `SERVICE` pattern. `pattern` keeps the original syntax so that
 * the pattern can be sent to the remote endpoint.
 *
 * @since 0.1.0
 * @category models
 */
export interface Service {
  readonly _tag: 'Service';
  readonly name: Term.NamedNode | Term.Variable;
  readonly silent: boolean;
  readonly input: Operation;
  readonly pattern: Ast.GroupPattern;
  readonly prefixes: Readonly<Record<string, string>>;
}

// -----------------------------------------------------------------------------
// Queries
// -----------------------------------------------------------------------------

/**
 * A translated query: the algebra of the WHERE clause plus solution
 * modifiers, the query form and the dataset clause.
 *
 * @since 0.1.0
 * @category models
 */
export type Query =
  | {
      readonly _tag: 'Select';
      readonly input: Operation;
      readonly variables: ReadonlyArray<Term.Variable>;
      readonly dataset?: Ast.DatasetClause | undefined;
    }
  | {
      readonly _tag: 'Construct';
      readonly input: Operation;
      readonly template: ReadonlyArray<Ast.TriplePattern>;
      readonly dataset?: Ast.DatasetClause | undefined;
    }
  | {
      readonly _tag: 'Ask';
      readonly input: Operation;
      readonly dataset?: Ast.DatasetClause | undefined;
    }
  | {
      readonly _tag: 'Describe';
      readonly input: Operation;
      readonly terms: ReadonlyArray<Term.NamedNode | Term.Variable>;
      readonly dataset?: Ast.DatasetClause | undefined;
    };

// -----------------------------------------------------------------------------
// Constructors
// -----------------------------------------------------------------------------

/**
 * The empty BGP: the join identity.
 *
 * @since 0.1.0
 * @category constructors
 */
export const unit: Bgp = { _tag: 'Bgp', patterns: [] };

/**
 * @since 0.1.0
 * @category constructors
 */
export const bgp = (patterns: ReadonlyArray<Ast.TriplePattern>): Bgp => ({ _tag: 'Bgp', patterns });

/**
 * @since 0.1.0
 * @category constructors
 */
export const join = (left: Operation, right: Operation): Join => ({ _tag: 'Join', left, right });

/**
 * @since 0.1.0
 * @category constructors
 */
export const leftJoin = (left: Operation, right: Operation, expression?: Expression): LeftJoin =>
  expression === undefined
    ? { _tag: 'LeftJoin', left, right }
    : { _tag: 'LeftJoin', left, right, expression };

/**
 * @since 0.1.0
 * @category constructors
 */
export const filter = (expression: Expression, input: Operation): Filter => ({
  _tag: 'Filter',
  expression,
  input,
});

/**
 * @since 0.1.0
 * @category constructors
 */
export const union = (left: Operation, right: Operation): Union => ({ _tag: 'Union', left, right });

/**
 * @since 0.1.0
 * @category constructors
 */
export const minus = (left: Operation, right: Operation): Minus => ({ _tag: 'Minus', left, right });

/**
 * @since 0.1.0
 * @category constructors
 */
export const extend = (
  input: Operation,
  variable: Term.Variable,
  expression: Expression,
): Extend => ({
  _tag: 'Extend',
  input,
  variable,
  expression,
});

/**
 * @since 0.1.0
 * @category constructors
 */
export const project = (input: Operation, variables: ReadonlyArray<Term.Variable>): Project => ({
  _tag: 'Project',
  input,
  variables,
});

// -----------------------------------------------------------------------------
// Utilities
// -----------------------------------------------------------------------------

/**
 * Whether a variable name is internal (introduced by translation for blank
 * nodes, property path sequences, group keys and aggregates).
 *
 * @since 0.1.0
 * @category utils
 */
export const isInternalVariable = (name: string): boolean => name.startsWith('@');

/** A string set of the type the variable helpers below return. */
type VariableSet = Map<string, true>;

/** The public, immutable `HashSet` of a variable set, copied once at the boundary. */
const toHashSet = (vars: VariableSet): HashSet.HashSet<string> => HashSet.fromIterable(vars.keys());

const termVariables = (target: Term.Term | Ast.TermPattern, out: VariableSet): void => {
  if (Term.isVariable(target)) out.set(target.value, true);
  else if (Term.isTriple(target)) {
    termVariables(target.subject, out);
    termVariables(target.predicate, out);
    termVariables(target.object, out);
  }
};

/**
 * The variables that may be bound by solutions of an operator ("in-scope"
 * variables, including internal ones).
 *
 * @since 0.1.0
 * @category utils
 */
export const variables = (op: Operation): HashSet.HashSet<string> => toHashSet(variableSet(op));

const variableSet = (op: Operation): VariableSet => {
  const out = StringMap.emptySet();
  collectVariables(op, out);
  return out;
};

const collectVariables = (op: Operation, out: VariableSet): void => {
  Match.value(op).pipe(
    Match.tag('Bgp', (options) =>
      options.patterns.forEach((pattern) => {
        termVariables(pattern.subject, out);
        termVariables(pattern.predicate, out);
        termVariables(pattern.object, out);
      }),
    ),
    Match.tag('Path', (path) => {
      termVariables(path.subject, out);
      termVariables(path.object, out);
    }),
    Match.tag('Join', 'LeftJoin', 'Union', (options) => {
      collectVariables(options.left, out);
      collectVariables(options.right, out);
    }),
    Match.tag('Minus', (options) => collectVariables(options.left, out)),
    Match.tag('Filter', 'OrderBy', 'Distinct', 'Reduced', 'Slice', (options) =>
      collectVariables(options.input, out),
    ),
    Match.tag('Graph', 'Service', (options) => {
      termVariables(options.name, out);
      collectVariables(options.input, out);
    }),
    Match.tag('Extend', (options) => {
      collectVariables(options.input, out);
      out.set(options.variable.value, true);
    }),
    Match.tag('Group', (group) => {
      group.keys.forEach((key) => out.set(key.variable.value, true));
      group.aggregates.forEach((aggregate) => out.set(aggregate.variable.value, true));
    }),
    Match.tag('Project', 'Values', (options) =>
      options.variables.forEach((variable) => out.set(variable.value, true)),
    ),
    Match.exhaustive,
  );
};

/**
 * The variables that are bound in every solution of an operator (as far as
 * can be determined statically).
 *
 * @since 0.1.0
 * @category utils
 */
export const certainVariables = (op: Operation): HashSet.HashSet<string> =>
  toHashSet(certainSet(op));

const certainSet = (op: Operation): VariableSet => {
  return Match.value(op).pipe(
    Match.tag('Bgp', 'Path', (options): VariableSet => variableSet(options)),
    Match.tag('Join', (options) => {
      const out = certainSet(options.left);
      certainSet(options.right).forEach((_, value) => out.set(value, true));
      return out;
    }),
    Match.tag('LeftJoin', 'Minus', (options) => certainSet(options.left)),
    Match.tag('Union', (options) => {
      const right = certainSet(options.right);
      return StringMap.setOf(
        globalThis.Array.from(certainSet(options.left).keys()).filter((value) => right.has(value)),
      );
    }),
    Match.tag('Filter', 'OrderBy', 'Distinct', 'Reduced', 'Slice', 'Extend', (options) =>
      certainSet(options.input),
    ),
    Match.tag('Graph', 'Service', (options) => {
      const out = certainSet(options.input);
      if (Term.isVariable(options.name)) out.set(options.name.value, true);
      return out;
    }),
    Match.tag('Group', () => StringMap.emptySet()),
    Match.tag('Project', (options) => {
      const inner = certainSet(options.input);
      return StringMap.setOf(
        options.variables.map((variable) => variable.value).filter((value) => inner.has(value)),
      );
    }),
    Match.tag('Values', (values) =>
      StringMap.setOf(
        values.variables
          .map((variable) => variable.value)
          .filter((value) => values.bindings.every((binding) => binding.map.has(value))),
      ),
    ),
    Match.exhaustive,
  );
};

/**
 * The variables mentioned by an expression (not looking into `EXISTS`).
 *
 * @since 0.1.0
 * @category utils
 */
export const expressionVariables = (expression: Expression): HashSet.HashSet<string> => {
  const out = StringMap.emptySet();
  const go = (entry: Expression): void => {
    Match.value(entry).pipe(
      Match.tag('Variable', 'Triple', (target) => termVariables(target, out)),
      Match.tag('Operation', 'FunctionCall', (call) => call.args.forEach(go)),
      Match.orElse(() => undefined),
    );
  };
  go(expression);
  return toHashSet(out);
};

/**
 * Whether an expression contains `EXISTS` / `NOT EXISTS`.
 *
 * @since 0.1.0
 * @category utils
 */
export const containsExists = (expression: Expression): boolean => {
  return Match.value(expression).pipe(
    Match.tag('Exists', () => true),
    Match.tag('Operation', 'FunctionCall', (call) => call.args.some(containsExists)),
    Match.orElse(() => false),
  );
};

/**
 * Rewrites an operator tree bottom-up: `callback` is applied to every node after
 * its children have been rewritten.
 *
 * @since 0.1.0
 * @category utils
 */
export const transform = (op: Operation, callback: (op: Operation) => Operation): Operation => {
  const go = (operation: Operation): Operation => callback(mapChildren(operation, go));
  return go(op);
};

/**
 * Applies `f` to the direct children of an operator.
 *
 * @since 0.1.0
 * @category utils
 */
export const mapChildren = (op: Operation, callback: (op: Operation) => Operation): Operation => {
  return Match.value(op).pipe(
    Match.tag('Bgp', 'Path', 'Values', (options): Operation => options),
    Match.tag('Join', 'Union', 'Minus', (options) => ({
      ...options,
      left: callback(options.left),
      right: callback(options.right),
    })),
    Match.tag('LeftJoin', (options) => ({
      ...options,
      left: callback(options.left),
      right: callback(options.right),
    })),
    Match.tag(
      'Filter',
      'Graph',
      'Extend',
      'Group',
      'OrderBy',
      'Project',
      'Distinct',
      'Reduced',
      'Slice',
      'Service',
      // SAFETY: every operator listed here has an `input`, and replacing it keeps the
      // operator's own tag.
      (options) => ({ ...options, input: callback(options.input) }),
    ),
    Match.exhaustive,
  );
};

const termText = (target: Term.Term | Ast.TermPattern): string =>
  Term.isTriple(target)
    ? `<<( ${termText(target.subject)} ${termText(target.predicate)} ${termText(target.object)} )>>`
    : target.toString();

const pathText = (path: Ast.Path): string => {
  return Match.value(path).pipe(
    Match.tag('PathLink', (pathLink) => termText(pathLink.iri)),
    Match.tag('PathInverse', (pathInverse) => `(inv ${pathText(pathInverse.path)})`),
    Match.tag(
      'PathSequence',
      (pathSequence) => `(seq ${pathSequence.paths.map(pathText).join(' ')})`,
    ),
    Match.tag(
      'PathAlternative',
      (pathAlternative) => `(alt ${pathAlternative.paths.map(pathText).join(' ')})`,
    ),
    Match.tag('PathZeroOrMore', (pathZeroOrMore) => `(path* ${pathText(pathZeroOrMore.path)})`),
    Match.tag('PathOneOrMore', (pathOneOrMore) => `(path+ ${pathText(pathOneOrMore.path)})`),
    Match.tag('PathZeroOrOne', (pathZeroOrOne) => `(path? ${pathText(pathZeroOrOne.path)})`),
    Match.tag(
      'PathNegated',
      (pathNegated) =>
        `(notoneof ${[...pathNegated.iris.map(termText), ...pathNegated.inverse.map((namedNode) => `^${termText(namedNode)}`)].join(' ')})`,
    ),
    Match.exhaustive,
  );
};

/**
 * Formats an expression as an S-expression (for debugging and logging).
 *
 * @since 0.1.0
 * @category formatting
 */
export const formatExpression = (expression: Expression): string => {
  return Match.value(expression).pipe(
    Match.tag(
      'Operation',
      (operationExpression) =>
        `(${operationExpression.operator.toLowerCase()} ${operationExpression.args.map(formatExpression).join(' ')})`,
    ),
    Match.tag(
      'FunctionCall',
      (functionCallExpression) =>
        `(${termText(functionCallExpression.function)} ${functionCallExpression.args.map(formatExpression).join(' ')})`,
    ),
    Match.tag(
      'Exists',
      (existsExpression) =>
        `(${existsExpression.negated ? 'notexists' : 'exists'} ${format(existsExpression.input)})`,
    ),
    Match.orElse((target) => termText(target)),
  );
};

/**
 * Formats an operator tree as an S-expression in the style of the SPARQL
 * Algebra notation (for debugging and logging).
 *
 * @since 0.1.0
 * @category formatting
 */
export const format = (op: Operation, indent = ''): string => {
  const next = `${indent}  `;
  const sub = (operation: Operation) => `\n${next}${format(operation, next)}`;
  return Match.value(op).pipe(
    Match.tag(
      'Bgp',
      (options) =>
        `(bgp${options.patterns.map((pattern) => ` (triple ${termText(pattern.subject)} ${termText(pattern.predicate)} ${termText(pattern.object)})`).join('')})`,
    ),
    Match.tag(
      'Path',
      (path) => `(path ${termText(path.subject)} ${pathText(path.path)} ${termText(path.object)})`,
    ),
    Match.tag('Join', (options) => `(join${sub(options.left)}${sub(options.right)})`),
    Match.tag(
      'LeftJoin',
      (options) =>
        `(leftjoin${sub(options.left)}${sub(options.right)}${options.expression !== undefined ? `\n${next}${formatExpression(options.expression)}` : ''})`,
    ),
    Match.tag(
      'Filter',
      (options) => `(filter ${formatExpression(options.expression)}${sub(options.input)})`,
    ),
    Match.tag('Union', (options) => `(union${sub(options.left)}${sub(options.right)})`),
    Match.tag('Graph', (graph) => `(graph ${termText(graph.name)}${sub(graph.input)})`),
    Match.tag(
      'Extend',
      (options) =>
        `(extend ((${termText(options.variable)} ${formatExpression(options.expression)}))${sub(options.input)})`,
    ),
    Match.tag('Minus', (options) => `(minus${sub(options.left)}${sub(options.right)})`),
    Match.tag(
      'Group',
      (group) =>
        `(group (${group.keys.map((key) => `(${termText(key.variable)} ${formatExpression(key.expression)})`).join(' ')}) (${group.aggregates
          .map(
            (aggregate) =>
              `(${termText(aggregate.variable)} (${aggregate.aggregate.name.toLowerCase()}${aggregate.aggregate.distinct ? ' distinct' : ''} ${aggregate.aggregate.expression === '*' ? '*' : formatExpression(aggregate.aggregate.expression)}))`,
          )
          .join(' ')})${sub(group.input)})`,
    ),
    Match.tag(
      'OrderBy',
      (orderBy) =>
        `(order (${orderBy.conditions.map((condition) => (condition.descending ? `(desc ${formatExpression(condition.expression)})` : formatExpression(condition.expression))).join(' ')})${sub(orderBy.input)})`,
    ),
    Match.tag(
      'Project',
      (options) => `(project (${options.variables.map(termText).join(' ')})${sub(options.input)})`,
    ),
    Match.tag('Distinct', (distinct) => `(distinct${sub(distinct.input)})`),
    Match.tag('Reduced', (reduced) => `(reduced${sub(reduced.input)})`),
    Match.tag(
      'Slice',
      (slice) => `(slice ${slice.offset} ${slice.limit ?? '_'}${sub(slice.input)})`,
    ),
    Match.tag(
      'Values',
      (values) =>
        `(table (vars ${values.variables.map(termText).join(' ')}) ${values.bindings.length} rows)`,
    ),
    Match.tag(
      'Service',
      (service) =>
        `(service ${service.silent ? 'silent ' : ''}${termText(service.name)}${sub(service.input)})`,
    ),
    Match.exhaustive,
  );
};

/**
 * Creates an internal variable.
 *
 * @since 0.1.0
 * @category constructors
 */
export const internalVariable = (name: string): Term.Variable => Term.variable(`@${name}`);

// -----------------------------------------------------------------------------
// Pre-binding
// -----------------------------------------------------------------------------

/**
 * Applies `f` to every graph pattern nested in an expression (the patterns
 * of `EXISTS` / `NOT EXISTS`).
 *
 * @since 0.1.0
 * @category utils
 */
export const mapExpressionPatterns = (
  expression: Expression,
  callback: (op: Operation) => Operation,
): Expression => {
  return Match.value(expression).pipe(
    Match.tag('Exists', (existsExpression): Expression => ({
      ...existsExpression,
      input: callback(existsExpression.input),
    })),
    Match.tag('Operation', (operationExpression) => ({
      ...operationExpression,
      args: operationExpression.args.map((arg) => mapExpressionPatterns(arg, callback)),
    })),
    Match.tag('FunctionCall', (functionCallExpression) => ({
      ...functionCallExpression,
      args: functionCallExpression.args.map((arg) => mapExpressionPatterns(arg, callback)),
    })),
    Match.orElse((entry) => entry),
  );
};

/**
 * Pre-binds variables in an algebra expression, following the "values
 * insertion" definition of SHACL-SPARQL (Appendix "Pre-binding of
 * Variables", aligned with the SPARQL `EXISTS` errata): every basic graph
 * pattern, property path and `GRAPH ?var` pattern `Y` — including those
 * nested in `EXISTS` — is replaced by `Join(Table(μ), Y)`, where `Table(μ)`
 * is a one-row `VALUES` table holding the pre-bound solution `μ`.
 *
 * The pre-bound values are also substituted into the replaced patterns,
 * which does not change the result (the join restores the bindings) but lets
 * the optimizer and the store use them as constants.
 *
 * Unlike a trailing `VALUES` clause, pre-bound values are visible to every
 * `FILTER` and `BIND`, including those of groups that never match the
 * variable: `SELECT $this WHERE { FILTER ($this = ex:a) }` has one solution
 * when `this` is pre-bound to `ex:a`. Queries using `MINUS`, `VALUES` or
 * `SERVICE`, rebinding a pre-bound variable with `AS`, or with sub-queries
 * that do not project the pre-bound variables, have no well-defined meaning
 * under pre-binding.
 *
 * @since 0.1.0
 * @category utils
 */
export const prebind = (op: Operation, bindings: Bindings): Operation => {
  if (bindings.map.size === 0) return op;
  const table: Values = {
    _tag: 'Values',
    variables: globalThis.Array.from(bindings.map.keys(), (value) => Term.variable(value)),
    bindings: [bindings],
  };
  const term = (termPattern: Ast.TermPattern): Ast.TermPattern => {
    if (Term.isVariable(termPattern)) return bindings.map.get(termPattern.value) ?? termPattern;
    if (Term.isTriple(termPattern)) {
      const firstTermPattern = term(termPattern.subject);
      const secondTermPattern = term(termPattern.predicate);
      const thirdTermPattern = term(termPattern.object);
      // Substituting ground terms into a triple pattern keeps each position's kind.
      return firstTermPattern === termPattern.subject &&
        secondTermPattern === termPattern.predicate &&
        thirdTermPattern === termPattern.object
        ? termPattern
        : Term.triple<any, any, any>(firstTermPattern, secondTermPattern, thirdTermPattern);
    }
    return termPattern;
  };
  const predicate = (varOrIri: Ast.VarOrIri): Ast.VarOrIri => {
    if (!Term.isVariable(varOrIri)) return varOrIri;
    const groundTerm = bindings.map.get(varOrIri.value);
    return Term.isNamedNode(groundTerm) ? groundTerm : varOrIri;
  };
  const expr = (expression: Expression): Expression => mapExpressionPatterns(expression, go);
  const go = (operation: Operation): Operation => {
    return Match.value(operation).pipe(
      Match.tag('Bgp', (other): Operation =>
        Array.isReadonlyArrayEmpty(other.patterns)
          ? table
          : join(
              table,
              bgp(
                other.patterns.map((pattern): Ast.TriplePattern => ({
                  _tag: 'TriplePattern',
                  subject: term(pattern.subject),
                  predicate: predicate(pattern.predicate),
                  object: term(pattern.object),
                })),
              ),
            ),
      ),
      Match.tag('Path', (path) =>
        join(table, { ...path, subject: term(path.subject), object: term(path.object) }),
      ),
      Match.tag('Graph', (graph) => {
        const input = go(graph.input);
        const value = Term.isVariable(graph.name) ? bindings.map.get(graph.name.value) : undefined;
        if (value === undefined) return { ...graph, input };
        return join(
          table,
          Term.isNamedNode(value) ? { ...graph, name: value, input } : { ...graph, input },
        );
      }),
      Match.tag('Filter', (item) => ({
        ...item,
        expression: expr(item.expression),
        input: go(item.input),
      })),
      Match.tag('LeftJoin', (left) =>
        left.expression === undefined
          ? { ...left, left: go(left.left), right: go(left.right) }
          : {
              ...left,
              left: go(left.left),
              right: go(left.right),
              expression: expr(left.expression),
            },
      ),
      Match.tag('Extend', (item) => ({
        ...item,
        expression: expr(item.expression),
        input: go(item.input),
      })),
      Match.tag('OrderBy', (orderBy) => ({
        ...orderBy,
        input: go(orderBy.input),
        conditions: orderBy.conditions.map((condition) => ({
          ...condition,
          expression: expr(condition.expression),
        })),
      })),
      Match.tag('Group', (group) => ({
        ...group,
        input: go(group.input),
        keys: group.keys.map((key) => ({ ...key, expression: expr(key.expression) })),
        aggregates: group.aggregates.map((aggregate) => ({
          ...aggregate,
          aggregate:
            aggregate.aggregate.expression === '*'
              ? aggregate.aggregate
              : { ...aggregate.aggregate, expression: expr(aggregate.aggregate.expression) },
        })),
      })),
      Match.orElse((item) => mapChildren(item, go)),
    );
  };
  return go(op);
};

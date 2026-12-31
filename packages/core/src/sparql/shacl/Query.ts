/**
 * SHACL-SPARQL queries: reading the `sh:select` / `sh:ask` queries of a
 * shapes graph with their prefix declarations (§5.2.1), enforcing the
 * syntactic restrictions of pre-binding (Appendix A) and substituting the
 * `$PATH` variable with a property path (§5.3, §6.3).
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Query } from "@thomasfosterau/effect-rdf/sparql/shacl"
 *
 * const program = Effect.gen(function* () {
 *   const query = yield* Query.compile(shapesGraph, constraintNode, {
 *     form: "select",
 *     prebound: ["this", "shapesGraph", "currentShape"],
 *     path: shape.path,
 *   })
 * })
 * ```
 *
 * @since 0.1.0
 */
import { Dataset, Term } from '../../index.ts';
import { Path, Sparql, Vocabulary } from '../../shacl/index.ts';
import { Ast, Parser } from '../index.ts';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import { pipe } from 'effect/Function';
import * as Match from 'effect/Match';
import * as HashSet from 'effect/HashSet';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';

const { sh } = Vocabulary;
const owlImports = Term.namedNode('http://www.w3.org/2002/07/owl#imports');

/**
 * The variables that are optional to pre-bind (and to project from
 * sub-queries): `$shapesGraph` and `$currentShape`.
 *
 * @since 0.1.0
 * @category constants
 */
export const optionalPrebound: HashSet.HashSet<string> = HashSet.make(
  'shapesGraph',
  'currentShape',
);

const fail = (message: string): Result.Result<never, Sparql.SparqlEvaluationError> =>
  Result.fail(new Sparql.SparqlEvaluationError({ message }));

// -----------------------------------------------------------------------------
// Prefixes
// -----------------------------------------------------------------------------

const noPrefixes: Result.Result<
  Record.ReadonlyRecord<string, string>,
  Sparql.SparqlEvaluationError
> = Result.succeed({});

/**
 * The prefix mappings of a SPARQL executable: the union of the
 * `sh:prefix` / `sh:namespace` pairs reachable via
 * `sh:prefixes/owl:imports* /sh:declare`. Fails when a prefix is declared
 * with two different namespaces (an ill-formed shapes graph) or a
 * declaration is malformed.
 *
 * @since 0.1.0
 * @category prefixes
 */
export const prefixes = (
  shapesGraph: Dataset.Dataset,
  node: Term.NamedNode | Term.BlankNode,
): Result.Result<Record.ReadonlyRecord<string, string>, Sparql.SparqlEvaluationError> =>
  Array.reduce(
    Array.flatMap(prefixNodes(shapesGraph, node), (current) =>
      Array.map(
        Dataset.objectsOf(shapesGraph, current, sh.declare),
        (declaration) => [current, declaration] as const,
      ),
    ),
    noPrefixes,
    (acc, [current, declaration]) =>
      Result.flatMap(acc, (declared) => declare(shapesGraph, declared, current, declaration)),
  );

/**
 * The nodes reachable via `sh:prefixes/owl:imports*` from `node`, depth
 * first (the order in which their declarations are read).
 */
const prefixNodes = (
  shapesGraph: Dataset.Dataset,
  node: Term.NamedNode | Term.BlankNode,
): ReadonlyArray<Term.Resource> => {
  const seen = MutableHashSet.empty<string>();
  const visit = (
    stack: Array.NonEmptyReadonlyArray<Term.GroundTerm>,
  ): readonly [Option.Option<Term.Resource>, ReadonlyArray<Term.GroundTerm>] => {
    const [rest, current] = Array.unappend(stack);
    if (MutableHashSet.has(seen, current.key) || !Term.isResource(current))
      return [Option.none(), rest];
    MutableHashSet.add(seen, current.key);
    return [
      Option.some(current),
      [...rest, ...Dataset.objectsOf(shapesGraph, current, owlImports)],
    ];
  };
  return Array.getSomes(
    Array.unfold(Dataset.objectsOf(shapesGraph, node, sh.prefixes), (stack) =>
      Array.isReadonlyArrayNonEmpty(stack) ? Option.some(visit(stack)) : Option.none(),
    ),
  );
};

const singleOf = <A extends Term.GroundTerm>(
  values: ReadonlyArray<Term.GroundTerm>,
  refinement: (t: Term.GroundTerm) => t is A,
): Option.Option<A> =>
  values.length === 1 ? Option.filter(Array.head(values), refinement) : Option.none();

const isLiteralOrIri = (groundTerm: Term.GroundTerm): groundTerm is Term.Literal | Term.NamedNode =>
  Term.isLiteral(groundTerm) || Term.isNamedNode(groundTerm);

/** Adds one `sh:declare` prefix declaration to those read before it. */
const declare = (
  shapesGraph: Dataset.Dataset,
  declared: Record.ReadonlyRecord<string, string>,
  current: Term.Resource,
  declaration: Term.GroundTerm,
): Result.Result<Record.ReadonlyRecord<string, string>, Sparql.SparqlEvaluationError> => {
  if (!Term.isResource(declaration))
    return fail(`sh:declare of ${current.key} must be an IRI or blank node`);
  const prefix = singleOf(Dataset.objectsOf(shapesGraph, declaration, sh.prefix), Term.isLiteral);
  const namespace = singleOf(
    Dataset.objectsOf(shapesGraph, declaration, sh.namespace),
    isLiteralOrIri,
  );
  if (Option.isNone(prefix) || Option.isNone(namespace)) {
    return fail(
      `prefix declaration ${declaration.key} needs exactly one literal sh:prefix and sh:namespace`,
    );
  }
  const name = prefix.value.value;
  const iri = namespace.value.value;
  const existing = Record.get(declared, name);
  if (Option.isSome(existing) && existing.value !== iri) {
    return fail(
      `prefix "${name}" is declared with two namespaces: <${existing.value}> and <${iri}>`,
    );
  }
  return Result.succeed(Record.set(declared, name, iri));
};

// -----------------------------------------------------------------------------
// Walking queries
// -----------------------------------------------------------------------------

/** A check of a query part: the error it finds, if any. */
type Check<A extends ReadonlyArray<unknown>> = (...args: A) => Option.Option<string>;

interface Visitor {
  readonly pattern: Check<[p: Ast.Pattern]>;
  readonly query: Check<[q: Ast.Query, nested: boolean]>;
  readonly variable: Check<[name: string]>;
}

const noError = (): Option.Option<string> => Option.none();

const visitNothing: Visitor = { pattern: noError, query: noError, variable: noError };

const isSelect = (query: Ast.Query): query is Ast.SelectQuery =>
  Predicate.isTagged(query, 'Select');

const termVariables = (target: Ast.TermPattern | Term.Term, out: (name: string) => void): void => {
  if (Predicate.isTagged(target, 'Variable')) out(target.value);
  else if (Predicate.isTagged(target, 'Triple')) {
    termVariables(target.subject, out);
    termVariables(target.predicate, out);
    termVariables(target.object, out);
  }
};

/** Visits every pattern, (sub-)query and variable occurrence; returns the first error. */
const walk = (root: Ast.Query, visitor: Partial<Visitor>): Option.Option<string> => {
  const visit: Visitor = { ...visitNothing, ...visitor };
  let error = Option.none<string>();
  const report = (option: Option.Option<string>) => {
    if (Option.isNone(error)) error = option;
  };
  const variable = (name: string) => report(visit.variable(name));
  const term = (target: Ast.TermPattern | Term.Term) => termVariables(target, variable);

  const expression = (expr: Ast.Expression): void => {
    return Match.value(expr).pipe(
      Match.tag('Variable', 'Triple', (entry) => {
        term(entry);
        return;
      }),
      Match.tag('Operation', 'FunctionCall', (entry) => {
        entry.args.forEach(expression);
        return;
      }),
      Match.tag('Aggregate', (aggregateExpression) => {
        if (aggregateExpression.expression !== '*') expression(aggregateExpression.expression);
        return;
      }),
      Match.tag('Exists', (existsExpression) => {
        pattern(existsExpression.pattern);
        return;
      }),
      Match.orElse(() => undefined),
    );
  };

  const pathTerms = (path: Ast.Path): void => {
    Match.value(path).pipe(
      Match.tag('PathLink', 'PathNegated', () => undefined),
      Match.tag('PathSequence', 'PathAlternative', (list) => list.paths.forEach(pathTerms)),
      Match.orElse((unary) => pathTerms(unary.path)),
    );
  };

  const pattern = (pat: Ast.Pattern): void => {
    report(visit.pattern(pat));
    return Match.value(pat).pipe(
      Match.tag('Bgp', (bgpPattern) => {
        Array.forEach(bgpPattern.triples, (triple) => {
          term(triple.subject);
          if (Predicate.isTagged(triple, 'TriplePattern')) term(triple.predicate);
          else pathTerms(triple.path);
          term(triple.object);
        });
        return;
      }),
      Match.tag('Group', (groupPattern) => {
        groupPattern.patterns.forEach(pattern);
        return;
      }),
      Match.tag('Optional', 'Minus', (part) => {
        pattern(part.pattern);
        return;
      }),
      Match.tag('Union', (unionPattern) => {
        unionPattern.patterns.forEach(pattern);
        return;
      }),
      Match.tag('Graph', 'Service', (part) => {
        term(part.name);
        pattern(part.pattern);
        return;
      }),
      Match.tag('Filter', (filterPattern) => {
        expression(filterPattern.expression);
        return;
      }),
      Match.tag('Bind', (bindPattern) => {
        expression(bindPattern.expression);
        variable(bindPattern.variable.value);
        return;
      }),
      Match.tag('Values', (valuesPattern) => {
        valuesPattern.variables.forEach((value) => variable(value.value));
        return;
      }),
      Match.tag('SubSelect', (subSelectPattern) => {
        query(subSelectPattern.query, true);
        return;
      }),
      Match.exhaustive,
    );
  };

  const query = (value: Ast.Query, nested: boolean): void => {
    report(visit.query(value, nested));
    if (isSelect(value) && value.projection !== '*') {
      Array.forEach(value.projection, (part) => {
        if (Predicate.isTagged(part, 'Variable')) variable(part.value);
        else {
          expression(part.expression);
          variable(part.variable.value);
        }
      });
    }
    if (Predicate.isTagged(value, 'Construct'))
      Array.forEach(value.template, (triplePattern) =>
        [triplePattern.subject, triplePattern.predicate, triplePattern.object].forEach(term),
      );
    if (Predicate.isTagged(value, 'Describe') && value.terms !== '*') value.terms.forEach(term);
    pattern(value.where);
    Array.forEach(value.groupBy, (groupCondition) => {
      expression(groupCondition.expression);
      if (groupCondition.variable !== undefined) variable(groupCondition.variable.value);
    });
    value.having.forEach(expression);
    Array.forEach(value.orderBy, (orderCondition) => expression(orderCondition.expression));
    if (value.values !== undefined) pattern(value.values);
  };

  query(root, false);
  return error;
};

/**
 * Checks the restrictions that SHACL places on queries evaluated with
 * pre-bound variables (Appendix A "Pre-binding of Variables in SPARQL
 * Queries"): no `MINUS`, no `SERVICE`, no `VALUES`, no `AS ?var` for a
 * potentially pre-bound variable, and sub-queries must project every
 * potentially pre-bound variable (except `shapesGraph` and `currentShape`).
 *
 * @since 0.1.0
 * @category validation
 */
export const checkPrebinding = (
  query: Ast.Query,
  prebound: Iterable<string>,
): Result.Result<Ast.Query, Sparql.SparqlEvaluationError> => {
  const ordered = Array.dedupe(Array.fromIterable(prebound));
  const potential = MutableHashSet.fromIterable(ordered);
  const rebinds = (variable: Term.Variable): Option.Option<string> =>
    MutableHashSet.has(potential, variable.value)
      ? Option.some(`the pre-bound variable ?${variable.value} must not be assigned with AS`)
      : Option.none();
  const unprojected = (selectQuery: Ast.SelectQuery): Option.Option<string> => {
    const projected = MutableHashSet.fromIterable(Ast.projectedVariables(selectQuery));
    return Option.map(
      Array.findFirst(
        ordered,
        (value) => !HashSet.has(optionalPrebound, value) && !MutableHashSet.has(projected, value),
      ),
      (value) => `sub-queries must project the pre-bound variable ?${value}`,
    );
  };
  const error = walk(query, {
    pattern: (pat) => {
      return Match.value(pat).pipe(
        Match.withReturnType<Option.Option<string>>(),
        Match.tag('Minus', () =>
          Option.some('MINUS is not allowed in SHACL-SPARQL queries with pre-bound variables'),
        ),
        Match.tag('Service', () =>
          Option.some('SERVICE is not allowed in SHACL-SPARQL queries with pre-bound variables'),
        ),
        Match.tag('Values', () =>
          Option.some('VALUES is not allowed in SHACL-SPARQL queries with pre-bound variables'),
        ),
        Match.tag('Bind', (bindPattern) => rebinds(bindPattern.variable)),
        Match.orElse(() => Option.none()),
      );
    },
    query: (value, nested) => {
      if (value.values !== undefined)
        return Option.some(
          'VALUES is not allowed in SHACL-SPARQL queries with pre-bound variables',
        );
      const projections =
        isSelect(value) && value.projection !== '*'
          ? Array.filter(value.projection, (part): part is Ast.Projection =>
              Predicate.isTagged(part, 'Projection'),
            )
          : [];
      return pipe(
        Array.findFirst(projections, (projection) => rebinds(projection.variable)),
        Option.orElse(() =>
          Array.findFirst(value.groupBy, (groupCondition) =>
            groupCondition.variable === undefined
              ? Option.none()
              : rebinds(groupCondition.variable),
          ),
        ),
        Option.orElse(() => (nested && isSelect(value) ? unprojected(value) : Option.none())),
      );
    },
  });
  return Option.match(error, { onNone: () => Result.succeed(query), onSome: fail });
};

// -----------------------------------------------------------------------------
// $PATH substitution
// -----------------------------------------------------------------------------

/**
 * Converts a SHACL property path to a SPARQL property path.
 *
 * @since 0.1.0
 * @category paths
 */
export const toSparqlPath = (path: Path.Path): Ast.Path => {
  return Match.value(path).pipe(
    Match.tag('PredicatePath', (step) => Ast.link(step.predicate)),
    Match.tag('SequencePath', (step) => Ast.sequence(...step.paths.map(toSparqlPath))),
    Match.tag('AlternativePath', (step) => Ast.alternative(...step.paths.map(toSparqlPath))),
    Match.tag('InversePath', (step) => Ast.inverse(toSparqlPath(step.path))),
    Match.tag('ZeroOrMorePath', (step) => Ast.zeroOrMore(toSparqlPath(step.path))),
    Match.tag('OneOrMorePath', (step) => Ast.oneOrMore(toSparqlPath(step.path))),
    Match.tag('ZeroOrOnePath', (step) => Ast.zeroOrOne(toSparqlPath(step.path))),
    Match.exhaustive,
  );
};

const PATH = 'PATH';

const isPathLink = (path: Ast.Path): path is Ast.PathLink => Predicate.isTagged(path, 'PathLink');

const mapGroup = (
  groupPattern: Ast.GroupPattern,
  transform: (t: Ast.TriplePattern | Ast.PathPattern) => Ast.TriplePattern | Ast.PathPattern,
): Ast.GroupPattern => ({
  ...groupPattern,
  patterns: groupPattern.patterns.map((pattern) => mapPattern(pattern, transform)),
});

const mapExpression = (
  expr: Ast.Expression,
  transform: (t: Ast.TriplePattern | Ast.PathPattern) => Ast.TriplePattern | Ast.PathPattern,
): Ast.Expression => {
  return Match.value(expr).pipe(
    Match.tag('Operation', (operationExpression) => ({
      ...operationExpression,
      args: operationExpression.args.map((arg) => mapExpression(arg, transform)),
    })),
    Match.tag('FunctionCall', (functionCallExpression) => ({
      ...functionCallExpression,
      args: functionCallExpression.args.map((arg) => mapExpression(arg, transform)),
    })),
    Match.tag('Aggregate', (aggregateExpression) =>
      aggregateExpression.expression === '*'
        ? aggregateExpression
        : {
            ...aggregateExpression,
            expression: mapExpression(aggregateExpression.expression, transform),
          },
    ),
    Match.tag('Exists', (existsExpression) => ({
      ...existsExpression,
      pattern: mapGroup(existsExpression.pattern, transform),
    })),
    Match.orElse((entry) => entry),
  );
};

const mapPattern = (
  pat: Ast.Pattern,
  transform: (t: Ast.TriplePattern | Ast.PathPattern) => Ast.TriplePattern | Ast.PathPattern,
): Ast.Pattern => {
  return Match.value(pat).pipe(
    Match.tag('Bgp', (bgpPattern) => ({
      ...bgpPattern,
      triples: bgpPattern.triples.map(transform),
    })),
    Match.tag('Group', (groupPattern) => mapGroup(groupPattern, transform)),
    Match.tag('Optional', 'Minus', 'Graph', 'Service', (pattern) => ({
      ...pattern,
      pattern: mapGroup(pattern.pattern, transform),
    })),
    Match.tag('Union', (unionPattern) => ({
      ...unionPattern,
      patterns: unionPattern.patterns.map((pattern) => mapGroup(pattern, transform)),
    })),
    Match.tag('Filter', (filterPattern) => ({
      ...filterPattern,
      expression: mapExpression(filterPattern.expression, transform),
    })),
    Match.tag('Bind', (bindPattern) => ({
      ...bindPattern,
      expression: mapExpression(bindPattern.expression, transform),
    })),
    Match.tag('Values', (valuesPattern) => valuesPattern),
    Match.tag('SubSelect', (subSelectPattern) => ({
      ...subSelectPattern,
      query: mapQuery(subSelectPattern.query, transform),
    })),
    Match.exhaustive,
  );
};

const mapQuery = <Q extends Ast.Query>(
  value: Q,
  transform: (t: Ast.TriplePattern | Ast.PathPattern) => Ast.TriplePattern | Ast.PathPattern,
): Q => {
  const expression = (entry: Ast.Expression) => mapExpression(entry, transform);
  const mapped: Q = {
    ...value,
    where: mapGroup(value.where, transform),
    having: value.having.map(expression),
    orderBy: value.orderBy.map((orderCondition) => ({
      ...orderCondition,
      expression: expression(orderCondition.expression),
    })),
    groupBy: value.groupBy.map((groupCondition) => ({
      ...groupCondition,
      expression: expression(groupCondition.expression),
    })),
  };
  if (!isSelect(value) || value.projection === '*') return mapped;
  return {
    ...mapped,
    projection: value.projection.map((part) =>
      Predicate.isTagged(part, 'Projection')
        ? { ...part, expression: expression(part.expression) }
        : part,
    ),
  };
};

/**
 * Substitutes the variable `$PATH` in the predicate position of triple
 * patterns with a property path (the `sh:path` of the current property
 * shape). Any other use of `$PATH` makes the query ill-formed.
 *
 * @since 0.1.0
 * @category paths
 */
export const substitutePath = <Q extends Ast.Query>(
  query: Q,
  path: Path.Path,
): Result.Result<Q, Sparql.SparqlEvaluationError> => {
  const sparqlPath = toSparqlPath(path);
  const substituted = mapQuery(query, (pattern) =>
    Predicate.isTagged(pattern, 'TriplePattern') &&
    Predicate.isTagged(pattern.predicate, 'Variable') &&
    pattern.predicate.value === PATH
      ? isPathLink(sparqlPath)
        ? Ast.triplePattern(pattern.subject, sparqlPath.iri, pattern.object)
        : Ast.pathPattern(pattern.subject, sparqlPath, pattern.object)
      : pattern,
  );
  const error = walk(substituted, {
    variable: (name) =>
      name === PATH
        ? Option.some('$PATH may only be used in the predicate position of triple patterns')
        : Option.none(),
  });
  return Option.match(error, { onNone: () => Result.succeed(substituted), onSome: fail });
};

// -----------------------------------------------------------------------------
// Compiling
// -----------------------------------------------------------------------------

/** The first of `required` that a `SELECT` query does not project. */
const unprojectedOf = (
  query: Ast.SelectQuery,
  required: ReadonlyArray<string>,
): Option.Option<string> => {
  const projected = MutableHashSet.fromIterable(Ast.projectedVariables(query));
  return Array.findFirst(required, (value) => !MutableHashSet.has(projected, value));
};

/**
 * How to compile a SHACL-SPARQL query.
 *
 * @since 0.1.0
 * @category models
 */
export interface CompileOptions {
  /** Read `sh:select` (a `SELECT` query) or `sh:ask` (an `ASK` query). */
  readonly form: 'select' | 'ask';
  /** The potentially pre-bound variables (checked against the pre-binding restrictions). */
  readonly prebound: ReadonlyArray<string>;
  /** The property path substituted for `$PATH`, for property shapes. */
  readonly path?: Path.Path;
  /** Variables a `SELECT` query must project (e.g. `this`). */
  readonly project?: ReadonlyArray<string>;
}

/**
 * Reads, parses and checks the `sh:select` or `sh:ask` query of a node of
 * the shapes graph (a SPARQL-based constraint, validator, target or target
 * type), using its prefix declarations. Fails with a
 * `SparqlEvaluationError` when the query is missing, ambiguous, does not
 * parse, has the wrong form or violates the pre-binding restrictions.
 *
 * @since 0.1.0
 * @category compiling
 */
export const compileResult = (
  shapesGraph: Dataset.Dataset,
  node: Term.NamedNode | Term.BlankNode,
  options: CompileOptions,
): Result.Result<Ast.Query, Sparql.SparqlEvaluationError> => {
  const property = options.form === 'select' ? sh.select : sh.ask;
  const literal = singleOf(Dataset.objectsOf(shapesGraph, node, property), Term.isLiteral);
  if (Option.isNone(literal)) {
    return fail(`${node.key} must have exactly one literal value for ${property.key}`);
  }
  const text = literal.value.value;
  return Result.flatMap(prefixes(shapesGraph, node), (declared) => {
    const parsed = Parser.parseQueryResult(text, { prefixes: declared });
    if (Result.isFailure(parsed)) {
      return Result.fail(
        new Sparql.SparqlEvaluationError({
          message: `the ${property.key} query of ${node.key} does not parse: ${parsed.failure.message}`,
          cause: parsed.failure,
        }),
      );
    }
    const query = parsed.success;
    const expected = options.form === 'select' ? 'Select' : 'Ask';
    if (!Predicate.isTagged(query, expected)) {
      return fail(
        `the ${property.key} query of ${node.key} must be a ${expected.toUpperCase()} query`,
      );
    }
    const missing = isSelect(query) ? unprojectedOf(query, options.project ?? []) : Option.none();
    if (Option.isSome(missing))
      return fail(`the query of ${node.key} must project ?${missing.value}`);
    return Result.flatMap(checkPrebinding(query, options.prebound), (checked) =>
      options.path === undefined ? Result.succeed(checked) : substitutePath(checked, options.path),
    );
  });
};

/**
 * `compileResult` as an `Effect`.
 *
 * @since 0.1.0
 * @category compiling
 */
export const compile = (
  shapesGraph: Dataset.Dataset,
  node: Term.NamedNode | Term.BlankNode,
  options: CompileOptions,
): Effect.Effect<Ast.Query, Sparql.SparqlEvaluationError> =>
  Effect.suspend(() => Effect.fromResult(compileResult(shapesGraph, node, options)));

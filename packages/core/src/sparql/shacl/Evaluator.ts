/**
 * The SHACL-SPARQL evaluator: an implementation of the
 * `Sparql.SparqlConstraintEvaluator` service of `@thomasfosterau/effect-rdf/shacl`
 * on the `@thomasfosterau/effect-rdf/sparql` engine. With it in the context,
 * `Validator.validate` supports
 *
 * - SPARQL-based constraints (`sh:sparql`, §5),
 * - SPARQL-based constraint components with `SELECT` validators
 *   (`sh:nodeValidator`, `sh:propertyValidator`) and `ASK` validators
 *   (`sh:validator`), with mandatory and optional parameters (§6),
 * - SPARQL-based targets (`sh:SPARQLTarget`) and target types
 *   (`sh:SPARQLTargetType`) of SHACL Advanced Features,
 *
 * with the pre-bound variables `$this`, `$value`, `$currentShape`,
 * `$shapesGraph` and the parameters, `$PATH` substitution, prefix
 * declarations (`sh:prefixes` / `sh:declare`) and the `?path`, `?value`,
 * `?message` and `?failure` result variables.
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Validator } from "@thomasfosterau/effect-rdf/shacl"
 * import { Evaluator } from "@thomasfosterau/effect-rdf/sparql/shacl"
 *
 * const report = Validator.validate(dataGraph, shapesGraph).pipe(
 *   Effect.provide(Evaluator.layer()),
 * )
 * ```
 *
 * The data graph is queried as the default graph; the shapes graph is
 * available as the named graph `$shapesGraph` (`GRAPH $shapesGraph { … }`).
 *
 * @since 0.1.0
 */
import { Dataset, Term, Vocab } from '../../index.ts';
import { Message, Path, Shapes, Sparql, Vocabulary } from '../../shacl/index.ts';
import { type Ast, Bindings, Engine, Store } from '../index.ts';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import { pipe } from 'effect/Function';
import * as HashMap from 'effect/HashMap';
import * as HashSet from 'effect/HashSet';
import * as Layer from 'effect/Layer';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import type * as Types from 'effect/Types';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Stream from 'effect/Stream';
import * as Query from './Query.ts';

const { sh } = Vocabulary;
const { rdf, xsd } = Vocab;

/**
 * Evaluator configuration.
 *
 * @since 0.1.0
 * @category models
 */
export interface EvaluatorOptions {
  /**
   * The IRI under which the shapes graph is visible as a named graph
   * (`$shapesGraph`). Defaults to `urn:x-shacl:shapesGraph`.
   */
  readonly shapesGraphIri?: string;
  /** Options of the SPARQL engine (e.g. extension `functions`). */
  readonly engine?: Omit<Engine.EngineOptions, 'unionDefaultGraph'>;
}

/**
 * The default IRI of the shapes graph as seen from SPARQL queries.
 *
 * @since 0.1.0
 * @category constants
 */
export const defaultShapesGraphIri = 'urn:x-shacl:shapesGraph';

/** The variables pre-bound for every constraint query. */
const constraintVariables = ['this', 'shapesGraph', 'currentShape'] as const;
/** Parameter names that would clash with SHACL-SPARQL variables. */
const reservedNames = HashSet.make('this', 'shapesGraph', 'currentShape', 'path', 'PATH', 'value');
const varName = /^[\p{L}\p{N}_][\p{L}\p{N}_\p{M}]*$/u;

type Node = Term.NamedNode | Term.BlankNode;
type Solution = ReadonlyMap<string, Term.GroundTerm>;

const isNode: (t: Term.Term) => t is Node = Term.isResource;

const evaluationError = (message: string, cause?: unknown) =>
  new Sparql.SparqlEvaluationError(cause === undefined ? { message } : { message, cause });

const TRUE = Term.literal('true', xsd.boolean).key;

interface Parameter {
  readonly path: Term.NamedNode;
  readonly name: string;
  readonly optional: boolean;
}

/** Reads one `sh:parameter` declaration, given the parameters read before it. */
const readParameter = (
  shapes: Dataset.Dataset,
  declaration: Node,
  parameter: Term.GroundTerm,
  out: ReadonlyArray<Parameter>,
): Result.Result<ReadonlyArray<Parameter>, Sparql.SparqlEvaluationError> => {
  const paths = isNode(parameter) ? Dataset.objectsOf(shapes, parameter, sh.path) : [];
  const path =
    paths.length === 1 ? Option.filter(Array.head(paths), Term.isNamedNode) : Option.none();
  if (Option.isNone(path)) {
    return Result.fail(
      evaluationError(`parameter ${parameter.key} of ${declaration.key} needs one IRI sh:path`),
    );
  }
  const name = Message.localName(path.value);
  if (!varName.test(name) || HashSet.has(reservedNames, name)) {
    return Result.fail(
      evaluationError(
        `parameter ${path.value.key} of ${declaration.key} has invalid name "${name}"`,
      ),
    );
  }
  if (out.some((part) => part.name === name)) {
    return Result.fail(
      evaluationError(`${declaration.key} declares two parameters named "${name}"`),
    );
  }
  const optional = isNode(parameter)
    ? Dataset.objectsOf(shapes, parameter, sh.optional).some((options) => options.key === TRUE)
    : false;
  return Result.succeed(Array.append(out, { path: path.value, name, optional }));
};

const noParameters: Result.Result<
  ReadonlyArray<Parameter>,
  Sparql.SparqlEvaluationError
> = Result.succeed([]);

/** The declared parameters of a constraint component or target type, with their names. */
const parametersOf = (
  shapes: Dataset.Dataset,
  declaration: Node,
): Effect.Effect<ReadonlyArray<Parameter>, Sparql.SparqlEvaluationError> =>
  Effect.suspend(() =>
    Effect.fromResult(
      Array.reduce(
        Dataset.objectsOf(shapes, declaration, sh.parameter),
        noParameters,
        (acc, parameter) =>
          Result.flatMap(acc, (out) => readParameter(shapes, declaration, parameter, out)),
      ),
    ),
  );

const literals = (shapes: Dataset.Dataset, node: Node, namedNode: Term.NamedNode) =>
  Dataset.objectsOf(shapes, node, namedNode).filter(Term.isLiteral);

type Bound = Iterable<readonly [string, Term.GroundTerm]>;

const prebinding = (record: Bound) => ({
  bindings: Bindings.fromEntries(record),
});

/** Maps a solution to a violation (§5.3.2 "Mapping of Solution Bindings to Result Properties"). */
const toViolation = (
  solution: Solution,
  shape: Shapes.Shape,
  messages: ReadonlyArray<Term.Literal>,
  parameters: ReadonlyArray<readonly [string, Term.GroundTerm]>,
): Effect.Effect<Sparql.Violation, Sparql.SparqlEvaluationError> => {
  const failure = solution.get('failure');
  if (failure !== undefined && failure.key === TRUE) {
    return Effect.fail(
      evaluationError(`a SPARQL constraint of ${shape.id.key} reported a failure`),
    );
  }
  const path = solution.get('path');
  const value = solution.get('value');
  const message = solution.get('message');
  // Solution bindings take precedence over parameter values of the same name.
  const bindings = HashMap.fromIterable(Bindings.fromEntries([...parameters, ...solution]).map);
  const focusNode = solution.get('this');
  const violationValue = value ?? (Predicate.isTagged(shape, 'NodeShape') ? focusNode : undefined);
  const violation: Types.Mutable<Sparql.Violation> = {
    messages: Term.isLiteral(message) ? [message] : messages,
    bindings,
  };
  if (focusNode !== undefined) violation.focusNode = focusNode;
  if (Term.isNamedNode(path)) violation.path = Path.predicate(path);
  if (violationValue !== undefined) violation.value = violationValue;
  return Effect.succeed(violation);
};

interface ValidatorQuery {
  readonly node: Node;
  readonly form: 'select' | 'ask';
}

/** Selects the validator of a constraint component for a shape (§6.2.3). */
const validatorOf = (
  shapes: Dataset.Dataset,
  component: Node,
  shape: Shapes.Shape,
): Option.Option<ValidatorQuery> => {
  const withQuery = (
    namedNode: Term.NamedNode,
    query: Term.NamedNode,
    form: ValidatorQuery['form'],
  ) =>
    Option.map(
      Array.findFirst(Dataset.objectsOf(shapes, component, namedNode).filter(isNode), (node) =>
        Array.isReadonlyArrayNonEmpty(Dataset.objectsOf(shapes, node, query)),
      ),
      (node): ValidatorQuery => ({ node, form }),
    );
  return pipe(
    Predicate.isTagged(shape, 'NodeShape')
      ? withQuery(sh.nodeValidator, sh.select, 'select')
      : withQuery(sh.propertyValidator, sh.select, 'select'),
    Option.orElse(() => withQuery(sh.validator, sh.ask, 'ask')),
  );
};

const focusNodes = (solutions: ReadonlyArray<Solution>) =>
  solutions.flatMap((solution) => {
    const groundTerm = solution.get('this');
    return groundTerm === undefined ? [] : [groundTerm];
  });

/**
 * Creates the evaluator service.
 *
 * Per data graph (and shapes graph) the evaluator builds an in-memory
 * SPARQL store once and caches compiled queries, so validating many focus
 * nodes does not re-parse queries.
 *
 * @since 0.1.0
 * @category constructors
 */
export const make = (
  options: EvaluatorOptions = {},
): Sparql.SparqlConstraintEvaluator['Service'] => {
  const shapesGraphNode = Term.namedNode(options.shapesGraphIri ?? defaultShapesGraphIri);

  interface Context {
    readonly engine: Engine.SparqlEngineShape;
    readonly queries: MutableHashMap.MutableHashMap<string, Ast.Query>;
  }
  const contexts = new WeakMap<Dataset.Dataset, WeakMap<Dataset.Dataset, Context>>();

  const contextFor = (data: Dataset.Dataset, shapes: Dataset.Dataset): Effect.Effect<Context> =>
    Effect.suspend(() => {
      let byShapes = contexts.get(data);
      if (byShapes === undefined) contexts.set(data, (byShapes = new WeakMap()));
      const cached = byShapes.get(shapes);
      if (cached !== undefined) return Effect.succeed(cached);
      const quads = [
        ...Array.map(
          Array.fromIterable(data),
          (datum) => new Term.Quad(datum.subject, datum.predicate, datum.object, Term.defaultGraph),
        ),
        ...Array.map(
          Array.fromIterable(shapes),
          (shape) => new Term.Quad(shape.subject, shape.predicate, shape.object, shapesGraphNode),
        ),
      ];
      return Effect.map(Store.makeMemory(Dataset.fromIterable(quads)), (store) => {
        const context: Context = {
          engine: Engine.make(store, { ...options.engine, unionDefaultGraph: false }),
          queries: MutableHashMap.empty(),
        };
        byShapes.set(shapes, context);
        return context;
      });
    });

  const compile = (
    context: Context,
    shapes: Dataset.Dataset,
    node: Node,
    compileOptions: Query.CompileOptions,
  ): Effect.Effect<Ast.Query, Sparql.SparqlEvaluationError> => {
    const key = [
      compileOptions.form,
      node.key,
      compileOptions.path === undefined ? '' : Path.toSparql(compileOptions.path),
      ...compileOptions.prebound,
    ].join(' ');
    return Option.match(MutableHashMap.get(context.queries, key), {
      onSome: Effect.succeed,
      onNone: () =>
        Effect.tap(Query.compile(shapes, node, compileOptions), (query) =>
          Effect.sync(() => MutableHashMap.set(context.queries, key, query)),
        ),
    });
  };

  const select = (
    context: Context,
    query: Ast.Query,
    bound: Bound,
  ): Effect.Effect<ReadonlyArray<Solution>, Sparql.SparqlEvaluationError> =>
    context.engine.select(query, prebinding(bound)).pipe(
      Effect.flatMap((result) => Stream.runCollect(result.bindings)),
      Effect.map((solutions) => solutions.map((solution) => solution.map)),
      Effect.mapError((sparqlError) =>
        evaluationError(`SPARQL evaluation failed: ${sparqlError.message}`, sparqlError),
      ),
    );

  const ask = (
    context: Context,
    query: Ast.Query,
    bound: Bound,
  ): Effect.Effect<boolean, Sparql.SparqlEvaluationError> =>
    context.engine
      .ask(query, prebinding(bound))
      .pipe(
        Effect.mapError((sparqlError) =>
          evaluationError(`SPARQL evaluation failed: ${sparqlError.message}`, sparqlError),
        ),
      );

  const evaluateSparqlConstraint = Effect.fnUntraced(function* (
    input: Sparql.ConstraintInput,
    constraint: Shapes.SparqlConstraint,
  ) {
    const shapes = input.shapesGraph.dataset;
    const context = yield* contextFor(input.dataGraph, shapes);
    const query = yield* compile(context, shapes, constraint.node, {
      form: 'select',
      prebound: constraintVariables,
      project: ['this'],
      ...(Predicate.isTagged(input.shape, 'PropertyShape') && { path: input.shape.path }),
    });
    const solutions = yield* select(context, query, [
      ['this', input.focusNode],
      ['shapesGraph', shapesGraphNode],
      ['currentShape', input.shape.id],
    ]);
    const messages = literals(shapes, constraint.node, sh.message);
    return yield* Effect.forEach(
      solutions,
      (solution) => toViolation(solution, input.shape, messages, []),
      {
        concurrency: 1,
      },
    );
  });

  const evaluateComponent = Effect.fnUntraced(function* (
    input: Sparql.ConstraintInput,
    constraint: Shapes.ComponentConstraint,
  ) {
    const shapes = input.shapesGraph.dataset;
    const found = validatorOf(shapes, constraint.component, input.shape);
    if (Option.isNone(found)) return [];
    const validator = found.value;
    const declared = yield* parametersOf(shapes, constraint.component);
    const parameters = constraint.parameters.map((parameter) => {
      const name =
        declared.find((data) => data.path.key === parameter.path.key)?.name ??
        Message.localName(parameter.path);
      return [name, parameter.value] as const;
    });
    const context = yield* contextFor(input.dataGraph, shapes);
    const potentiallyBound = [
      ...constraintVariables,
      ...declared.map((parameter) => parameter.name),
      ...(validator.form === 'ask' ? ['value'] : []),
    ];
    const query = yield* compile(context, shapes, validator.node, {
      form: validator.form,
      prebound: potentiallyBound,
      project: validator.form === 'select' ? ['this'] : [],
      ...(validator.form === 'select' &&
        Predicate.isTagged(input.shape, 'PropertyShape') && { path: input.shape.path }),
    });
    const validatorMessages = literals(shapes, validator.node, sh.message);
    const messages = Array.isReadonlyArrayNonEmpty(validatorMessages)
      ? validatorMessages
      : literals(shapes, constraint.component, sh.message);
    const bound: Array<readonly [string, Term.GroundTerm]> = [
      ['this', input.focusNode],
      ['shapesGraph', shapesGraphNode],
      ['currentShape', input.shape.id],
      ...parameters,
    ];
    if (validator.form === 'select') {
      const solutions = yield* select(context, query, bound);
      return yield* Effect.forEach(
        solutions,
        (solution) => toViolation(solution, input.shape, messages, parameters),
        { concurrency: 1 },
      );
    }
    const failing = yield* Effect.filter(input.valueNodes, (value) =>
      Effect.map(ask(context, query, [...bound, ['value', value]]), (ok) => !ok),
    );
    return yield* Effect.forEach(
      failing,
      (value) =>
        toViolation(
          Bindings.fromEntries([
            ['this', input.focusNode],
            ['value', value],
          ]).map,
          input.shape,
          messages,
          parameters,
        ),
      { concurrency: 1 },
    );
  });

  const evaluateConstraint: Sparql.SparqlConstraintEvaluator['Service']['evaluateConstraint'] = (
    input,
  ) =>
    Predicate.isTagged(input.constraint, 'Sparql')
      ? evaluateSparqlConstraint(input, input.constraint)
      : evaluateComponent(input, input.constraint);

  const selectTargets: Sparql.SparqlConstraintEvaluator['Service']['selectTargets'] =
    Effect.fnUntraced(function* (input) {
      const shapes = input.shapesGraph.dataset;
      const target = input.target;
      if (!isNode(target)) {
        return yield* evaluationError(
          `sh:target of ${input.shape.id.key} must be an IRI or blank node`,
        );
      }
      const context = yield* contextFor(input.dataGraph, shapes);

      // SPARQL-based target: the target node carries the query.
      if (Array.isReadonlyArrayNonEmpty(Dataset.objectsOf(shapes, target, sh.select))) {
        const query = yield* compile(context, shapes, target, {
          form: 'select',
          prebound: [],
          project: ['this'],
        });
        return focusNodes(yield* select(context, query, []));
      }

      // SPARQL-based target type: a type of the target node carries the query.
      const type = Dataset.objectsOf(shapes, target, rdf.type)
        .filter(isNode)
        .find((node) => Array.isReadonlyArrayNonEmpty(Dataset.objectsOf(shapes, node, sh.select)));
      if (type === undefined) {
        return yield* evaluationError(
          `unsupported custom target ${target.key} of ${input.shape.id.key} (neither a sh:SPARQLTarget nor an instance of a sh:SPARQLTargetType)`,
        );
      }
      const declared = yield* parametersOf(shapes, type);
      const supplied = declared.map((parameter) => ({
        parameter,
        values: Dataset.objectsOf(shapes, target, parameter.path),
      }));
      const invalid = ({ values }: (typeof supplied)[number]) =>
        values.length > 1 || values.some(Term.isBlankNode);
      // The first parameter that is ill-valued or required but missing decides,
      // in declaration order.
      const problem = supplied.find(
        (state) =>
          invalid(state) || (Array.isReadonlyArrayEmpty(state.values) && !state.parameter.optional),
      );
      if (problem !== undefined) {
        if (!invalid(problem)) return [];
        return yield* evaluationError(
          `target ${target.key} needs at most one non-blank value for ${problem.parameter.path.key}`,
        );
      }
      const bound = supplied.flatMap(({ parameter, values }) =>
        values.slice(0, 1).map((value) => [parameter.name, value] as const),
      );
      const query = yield* compile(context, shapes, type, {
        form: 'select',
        prebound: declared.map((parameter) => parameter.name),
        project: ['this'],
      });

      return focusNodes(yield* select(context, query, bound));
    });

  return Sparql.SparqlConstraintEvaluator.of({ evaluateConstraint, selectTargets });
};

/**
 * A layer providing the SHACL-SPARQL evaluator.
 *
 * @since 0.1.0
 * @category layers
 */
export const layer = (options?: EvaluatorOptions): Layer.Layer<Sparql.SparqlConstraintEvaluator> =>
  Layer.sync(Sparql.SparqlConstraintEvaluator, () => make(options));

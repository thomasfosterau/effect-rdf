/**
 * The SPARQL engine service: parses, translates, optimises and evaluates
 * queries and updates against the `QuadStore` service.
 *
 * Query evaluation is streaming: `SELECT` results are a lazy `Stream` of
 * solutions, `CONSTRUCT`/`DESCRIBE` a lazy stream of triples, and `ASK`
 * stops at the first solution. Operators that need all solutions
 * (`ORDER BY`, `GROUP BY`, the right side of joins) materialise as needed.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Stream from 'effect/Stream';
import * as Term from '../Term.ts';
import * as Algebra from './Algebra.ts';
import type * as Ast from './Ast.ts';
import * as B from './Bindings.ts';
import { EvaluationError, UpdateError } from './Errors.ts';
import * as Expression from './Expression.ts';
import type * as Functions from './Functions.ts';
import * as Evaluator from './internal/evaluator.ts';
import * as StringMap from './internal/stringMap.ts';
import * as Optimizer from './Optimizer.ts';
import * as Parser from './Parser.ts';
import type * as Results from './Results.ts';
import * as Store from './Store.ts';
import * as Translate from './Translate.ts';
import * as Predicate from 'effect/Predicate';

/**
 * Any error produced by the engine.
 *
 * @since 0.1.0
 * @category errors
 */
export type SparqlError =
  | Parser.SparqlParseError
  | EvaluationError
  | UpdateError
  | Store.StoreError;

/**
 * Evaluates `SERVICE` patterns (federation). Receives the endpoint, the
 * algebra node (whose `pattern` holds the original syntax) and must return
 * the solutions of the remote pattern.
 *
 * @since 0.1.0
 * @category models
 */
export type ServiceHandler = (
  endpoint: Term.NamedNode,
  service: Algebra.Service,
) => Stream.Stream<B.Bindings, EvaluationError | Store.StoreError>;

/**
 * Loads a remote document for `LOAD`.
 *
 * @since 0.1.0
 * @category models
 */
export type Loader = (iri: Term.NamedNode) => Effect.Effect<Iterable<Term.Quad>, UpdateError>;

/**
 * Engine configuration.
 *
 * @since 0.1.0
 * @category models
 */
export interface EngineOptions {
  /**
   * When `true`, the default graph (absent `FROM`) is the union of all
   * graphs in the store; otherwise it is the store's default graph.
   */
  readonly unionDefaultGraph?: boolean;
  /** Base IRI for parsing and for `IRI()`. */
  readonly baseIri?: string;
  /** Extension functions. */
  readonly functions?: Functions.Registry;
  /** Federation support for `SERVICE`. */
  readonly service?: ServiceHandler;
  /** Document loader for `LOAD`. */
  readonly load?: Loader;
  /** Whether to run the algebra optimizer (default `true`). */
  readonly optimize?: boolean;
  /**
   * Record the text of string queries and updates on their spans
   * (`sparql.query.text`). Off by default: query text may contain user data.
   */
  readonly traceQueryText?: boolean;
}

/**
 * Per-request options.
 *
 * @since 0.1.0
 * @category models
 */
export interface RequestOptions {
  /** Base IRI used when parsing a query string. */
  readonly baseIri?: string;
  /** Prefixes available without declaration when parsing. */
  readonly prefixes?: Readonly<Record<string, string>>;
  /**
   * Overrides the dataset (e.g. the `default-graph-uri` / `named-graph-uri`
   * protocol parameters). A `FROM` / `FROM NAMED` clause in the query takes
   * precedence.
   */
  readonly dataset?: Store.DatasetSpec;
  /**
   * Pre-bound variables (initial bindings). The solution is inserted into
   * every basic graph pattern, property path and `GRAPH ?var` pattern of the
   * query as described by `Algebra.prebind`, so the values are visible to
   * every `FILTER` and `BIND` of the query — the pre-binding semantics of
   * SHACL-SPARQL and of SPARQL `EXISTS`.
   */
  readonly bindings?: B.Bindings;
}

/**
 * The engine service.
 *
 * @since 0.1.0
 * @category models
 */
export interface SparqlEngineShape {
  /** Evaluates a query of any form. */
  readonly query: (
    query: string | Ast.Query,
    options?: RequestOptions,
  ) => Effect.Effect<Results.QueryResult<SparqlError>, SparqlError>;
  /** Evaluates a `SELECT` query (fails for other forms). */
  readonly select: (
    query: string | Ast.Query,
    options?: RequestOptions,
  ) => Effect.Effect<Results.SelectResult<SparqlError>, SparqlError>;
  /** Evaluates an `ASK` query. */
  readonly ask: (
    query: string | Ast.Query,
    options?: RequestOptions,
  ) => Effect.Effect<boolean, SparqlError>;
  /** Evaluates a `CONSTRUCT` or `DESCRIBE` query. */
  readonly construct: (
    query: string | Ast.Query,
    options?: RequestOptions,
  ) => Effect.Effect<Stream.Stream<Term.Quad, SparqlError>, SparqlError>;
  /** Executes an update request atomically. */
  readonly update: (
    update: string | Ast.Update,
    options?: RequestOptions,
  ) => Effect.Effect<void, SparqlError>;
  /** Evaluates an algebra expression directly. */
  readonly evaluate: (
    op: Algebra.Operation,
    options?: RequestOptions,
  ) => Stream.Stream<B.Bindings, SparqlError>;
}

/**
 * The SPARQL engine service.
 *
 * @since 0.1.0
 * @category services
 */
export class SparqlEngine extends Context.Service<SparqlEngine, SparqlEngineShape>()(
  '@thomasfosterau/effect-rdf/sparql/SparqlEngine',
) {}

// -----------------------------------------------------------------------------
// Implementation
// -----------------------------------------------------------------------------

/**
 * A template term instantiated for a solution; `None` where a variable is
 * unbound or a triple term would be ill-formed. Plain branches rather than
 * `Match`: it runs for every template term per solution.
 */
const groundTemplateTerm = (
  termPattern: Ast.TermPattern,
  bindings: B.Bindings,
  bnodes: Map<string, Term.BlankNode>,
): Option.Option<Term.Term> => {
  if (Term.isVariable(termPattern))
    return Option.fromUndefinedOr(bindings.map.get(termPattern.value));
  if (Term.isBlankNode(termPattern)) {
    const existing = bnodes.get(termPattern.value);
    if (existing !== undefined) return Option.some(existing);
    const blankNode = Term.blankNode();
    bnodes.set(termPattern.value, blankNode);
    return Option.some(blankNode);
  }
  if (Term.isTriple(termPattern)) {
    return Option.map(
      groundTriple(
        termPattern.subject,
        termPattern.predicate,
        termPattern.object,
        bindings,
        bnodes,
      ),
      ([subject, predicate, options]) => Term.triple(subject, predicate, options),
    );
  }
  return Option.some(termPattern);
};

/** The instantiated subject, predicate and object, if they form a well-formed triple. */
const groundTriple = (
  subject: Ast.TermPattern,
  predicate: Ast.TermPattern,
  object: Ast.TermPattern,
  bindings: B.Bindings,
  bnodes: Map<string, Term.BlankNode>,
): Option.Option<readonly [Term.Subject, Term.Predicate, Term.Object]> => {
  const firstOption = groundTemplateTerm(subject, bindings, bnodes);
  const secondOption = groundTemplateTerm(predicate, bindings, bnodes);
  const thirdOption = groundTemplateTerm(object, bindings, bnodes);
  if (Option.isNone(firstOption) || Option.isNone(secondOption) || Option.isNone(thirdOption))
    return Option.none();
  const [sv, pv, ov] = [firstOption.value, secondOption.value, thirdOption.value];
  return Term.isSubject(sv) && Term.isNamedNode(pv) && Term.isObject(ov)
    ? Option.some([sv, pv, ov] as const)
    : Option.none();
};

/** The graph of a template quad for a solution: an IRI or the default graph. */
const groundGraph = (
  quadPattern: Ast.QuadPattern,
  bindings: B.Bindings,
  bnodes: Map<string, Term.BlankNode>,
  defaultGraph: Term.Graph,
): Option.Option<Term.Graph> => {
  if (Term.isDefaultGraph(quadPattern.graph)) return Option.some(defaultGraph);
  const option = groundTemplateTerm(quadPattern.graph, bindings, bnodes);
  return Option.isSome(option) &&
    (Term.isNamedNode(option.value) || Term.isDefaultGraph(option.value))
    ? Option.some(option.value)
    : Option.none();
};

const instantiate = (
  template: ReadonlyArray<Ast.QuadPattern>,
  bindings: B.Bindings,
  defaultGraph: Term.Graph,
): Array<Term.Quad> => {
  const bnodes = StringMap.empty<Term.BlankNode>();
  return Array.filterMap(template, (quadPattern) => {
    const triple = groundTriple(
      quadPattern.subject,
      quadPattern.predicate,
      quadPattern.object,
      bindings,
      bnodes,
    );
    const option = groundGraph(quadPattern, bindings, bnodes, defaultGraph);
    if (Option.isNone(triple) || Option.isNone(option)) return Result.failVoid;
    const [subject, predicate, options] = triple.value;
    return Result.succeed(new Term.Quad(subject, predicate, options, option.value));
  });
};

/** The options of a request that gave none. */
const noRequest: RequestOptions = {};

const prebind = (op: Algebra.Operation, request: RequestOptions): Algebra.Operation =>
  request.bindings === undefined ? op : Algebra.prebind(op, request.bindings);

const dedupeQuads = <E>(quads: Stream.Stream<Term.Quad, E>): Stream.Stream<Term.Quad, E> =>
  Stream.suspend(() => {
    const seen = StringMap.emptySet();
    return Stream.filter(quads, (quad) => {
      const key = quad.key;
      if (seen.has(key)) return false;
      seen.set(key, true);
      return true;
    });
  });

/** The distinct triples of a template, a chunk of solutions at a time. */
const constructed = (
  template: ReadonlyArray<Ast.QuadPattern>,
  solutions: Stream.Stream<B.Bindings, SparqlError>,
): Stream.Stream<Term.Quad, SparqlError> =>
  Stream.mapAccumArray(solutions, StringMap.emptySet, (seen, chunk) => {
    const quads: Array<Term.Quad> = [];
    Array.forEach(chunk, (bindings) => {
      instantiate(template, bindings, Term.defaultGraph).forEach((quad) => {
        if (seen.has(quad.key)) return;
        seen.set(quad.key, true);
        quads.push(quad);
      });
    });
    return [seen, quads] as const;
  });

const describeResources = (
  terms: ReadonlyArray<Term.NamedNode | Term.Variable>,
  solutions: Stream.Stream<B.Bindings, SparqlError>,
  env: Evaluator.Env,
): Stream.Stream<Term.Quad, SparqlError> => {
  const constants = terms.filter(Term.isNamedNode);
  const vars = terms.filter(Term.isVariable);
  const resources: Stream.Stream<Term.GroundTerm, SparqlError> = Stream.concat(
    Stream.fromIterable(constants),
    Array.isReadonlyArrayEmpty(vars)
      ? Stream.empty
      : Stream.flatMap(solutions, (bindings) =>
          Stream.fromIterable(
            vars.flatMap((variable) => {
              const groundTerm = bindings.map.get(variable.value);
              return groundTerm === undefined ? [] : [groundTerm];
            }),
          ),
        ),
  );
  // Concise bounded description: outgoing triples, recursively through
  // blank node objects.
  const cbd = (
    resource: Term.GroundTerm,
    seen: Map<string, true>,
  ): Stream.Stream<Term.Quad, SparqlError> =>
    Stream.flatMap(Evaluator.matchQuads(env, { subject: resource }), (query) => {
      const quad = new Term.Quad(query.subject, query.predicate, query.object, Term.defaultGraph);
      const object = query.object;
      if (Term.isBlankNode(object) && !seen.has(object.key)) {
        seen.set(object.key, true);
        return Stream.concat(Stream.succeed(quad), cbd(object, seen));
      }
      return Stream.succeed(quad);
    });
  return dedupeQuads(
    Stream.suspend(() => {
      const described = StringMap.emptySet();
      return Stream.flatMap(resources, (groundTerm) => {
        if (described.has(groundTerm.key)) return Stream.empty;
        described.set(groundTerm.key, true);
        return cbd(groundTerm, StringMap.setOf([groundTerm.key]));
      });
    }),
  );
};

const updateFailed = (message: string) => Effect.fail(new UpdateError({ message }));

const freshBlankNodes = (quads: ReadonlyArray<Term.Quad>): Array<Term.Quad> => {
  const map = StringMap.empty<Term.BlankNode>();
  return quads.map((quad) =>
    Term.mapTerms(quad, (target) => {
      if (!Term.isBlankNode(target)) return target;
      const existing = map.get(target.value);
      if (existing !== undefined) return existing;
      const blankNode = Term.blankNode();
      map.set(target.value, blankNode);
      return blankNode;
    }),
  );
};

const quadPatternsToAlgebra = (patterns: ReadonlyArray<Ast.QuadPattern>): Algebra.Operation => {
  const byGraph = StringMap.empty<{
    graph: Ast.QuadPattern['graph'];
    triples: Array<Ast.TriplePattern>;
  }>();
  patterns.forEach((pattern) => {
    const triple: Ast.TriplePattern = {
      _tag: 'TriplePattern',
      subject: pattern.subject,
      predicate: pattern.predicate,
      object: pattern.object,
    };
    const entry = byGraph.get(pattern.graph.key);
    if (entry === undefined)
      byGraph.set(pattern.graph.key, { graph: pattern.graph, triples: [triple] });
    else entry.triples.push(triple);
  });
  const parts = globalThis.Array.from(byGraph.values()).map(
    ({ graph, triples }): Algebra.Operation =>
      Term.isDefaultGraph(graph)
        ? Algebra.bgp(triples)
        : { _tag: 'Graph', name: graph, input: Algebra.bgp(triples) },
  );
  return Array.isReadonlyArrayEmpty(parts)
    ? Algebra.unit
    : parts.reduce((accumulated, part) => Algebra.join(accumulated, part));
};

/**
 * Creates the engine over a quad store.
 *
 * @since 0.1.0
 * @category constructors
 */
export const make = (
  store: Store.QuadStoreShape,
  options: EngineOptions = {},
): SparqlEngineShape => {
  const defaultDataset: Store.DatasetSpec = {
    defaultGraph: options.unionDefaultGraph === true ? 'union' : 'default',
    namedGraphs: 'all',
  };

  const datasetFor = (
    clause: Option.Option<Ast.DatasetClause>,
    request: RequestOptions,
  ): Store.DatasetSpec =>
    Option.isSome(clause)
      ? { defaultGraph: clause.value.default, namedGraphs: clause.value.named }
      : (request.dataset ?? defaultDataset);

  const service = Option.map(
    Option.fromUndefinedOr(options.service),
    (handler): Evaluator.ServiceHandler =>
      (endpoint, op) =>
        handler(endpoint, op),
  );

  const makeEnv = (dataset: Store.DatasetSpec, baseIri: Option.Option<string>): Evaluator.Env => ({
    store,
    dataset,
    graph: { _tag: 'DefaultGraph' },
    context: B.empty,
    short: false,
    expr: Expression.makeContext({
      ...Option.match(baseIri, { onNone: () => ({}), onSome: (right) => ({ baseIri: right }) }),
      ...(options.functions !== undefined && { functions: options.functions }),
    }),
    service,
  });

  /** The base IRI of a request: its prologue's, the request's or the engine's. */
  const baseIriFor = (request: RequestOptions, prologue?: Ast.Prologue): Option.Option<string> =>
    Option.fromUndefinedOr(prologue?.base ?? request.baseIri ?? options.baseIri);

  const parseOptionsFor = (request: RequestOptions): Parser.ParseOptions => {
    const baseIri = request.baseIri ?? options.baseIri;
    return {
      ...(baseIri !== undefined && { baseIri }),
      ...(request.prefixes !== undefined && { prefixes: request.prefixes }),
    };
  };

  const parseQuery = (query: string | Ast.Query, request: RequestOptions) =>
    Predicate.isString(query)
      ? Parser.parseQuery(query, parseOptionsFor(request))
      : Effect.succeed(query);

  const optimize = (op: Algebra.Operation, env: Evaluator.Env) =>
    options.optimize === false
      ? Effect.succeed(op)
      : Optimizer.optimize(op, { store, dataset: env.dataset, graph: env.graph });

  const run = (query: Ast.Query, request: RequestOptions) =>
    Effect.gen(function* () {
      const algebra = Translate.translateQuery(query);
      const env = makeEnv(
        datasetFor(Option.fromUndefinedOr(algebra.dataset), request),
        baseIriFor(request, query.prologue),
      );
      const input = yield* optimize(prebind(algebra.input, request), env);

      return { algebra, env, input };
    });

  // Span attributes for a request: its text only when `traceQueryText` opts in.
  const textAttributes = (text: string | Ast.Query | Ast.Update): Record<string, string> =>
    options.traceQueryText === true && Predicate.isString(text)
      ? { 'sparql.query.text': text }
      : {};

  const query: SparqlEngineShape['query'] = (value, request = noRequest) =>
    Effect.gen(function* () {
      const ast = yield* parseQuery(value, request);
      const { algebra, env, input } = yield* run(ast, request);
      yield* Effect.annotateCurrentSpan('sparql.query.form', algebra._tag);
      const solutions = Evaluator.evaluate(
        input,
        Predicate.isTagged(algebra, 'Ask') ? { ...env, short: true } : env,
      );
      return yield* Match.value(algebra).pipe(
        Match.tag('Select', (state) =>
          Effect.succeed({
            _tag: 'Select',
            variables: state.variables,
            bindings: solutions,
          } as const),
        ),
        Match.tag('Ask', () =>
          Effect.map(
            Stream.runHead(solutions),
            (head) =>
              ({
                _tag: 'Ask',
                value: Option.isSome(head),
              }) as const,
          ),
        ),
        Match.tag('Construct', (current) => {
          const template = current.template.map(
            (triplePattern) =>
              ({
                _tag: 'QuadPattern',
                subject: triplePattern.subject,
                predicate: triplePattern.predicate,
                object: triplePattern.object,
                graph: Term.defaultGraph,
              }) satisfies Ast.QuadPattern,
          );
          return Effect.succeed({
            _tag: 'Graph',
            quads: constructed(template, solutions),
          } as const);
        }),
        Match.tag('Describe', (describe) =>
          Effect.succeed({
            _tag: 'Graph',
            quads: describeResources(describe.terms, solutions, env),
          } as const),
        ),
        Match.exhaustive,
      );
    }).pipe(Effect.withSpan('SparqlEngine.query', { attributes: textAttributes(value) }));

  const select: SparqlEngineShape['select'] = (value, request) =>
    Effect.filterOrFail(
      query(value, request),
      (queryResult) => Predicate.isTagged(queryResult, 'Select'),
      () => new EvaluationError({ message: 'Not a SELECT query' }),
    );

  const ask: SparqlEngineShape['ask'] = (value, request) =>
    Effect.flatMap(query(value, request), (queryResult) =>
      Predicate.isTagged(queryResult, 'Ask')
        ? Effect.succeed(queryResult.value)
        : Effect.fail(new EvaluationError({ message: 'Not an ASK query' })),
    );

  const construct: SparqlEngineShape['construct'] = (value, request) =>
    Effect.flatMap(query(value, request), (queryResult) =>
      Predicate.isTagged(queryResult, 'Graph')
        ? Effect.succeed(queryResult.quads)
        : Effect.fail(new EvaluationError({ message: 'Not a CONSTRUCT or DESCRIBE query' })),
    );

  // --- updates ---------------------------------------------------------------

  const graphExists = (graphOrDefault: Ast.GraphOrDefault) =>
    Term.isDefaultGraph(graphOrDefault) ? Effect.succeed(true) : store.hasGraph(graphOrDefault);

  const graphQuads = (graph: Term.Graph) => Stream.runCollect(store.match({ graph }));

  const clearTarget = (target: Ast.GraphTarget, silent: boolean, drop: boolean) =>
    Match.value(target).pipe(
      Match.tag('Default', (): Effect.Effect<void, SparqlError> => store.clear(Term.defaultGraph)),
      Match.tag('NamedNode', (graph) =>
        Effect.flatMap(store.hasGraph(graph), (exists): Effect.Effect<void, SparqlError> => {
          if (!exists)
            return silent ? Effect.void : updateFailed(`Graph <${graph.value}> does not exist`);
          return drop ? store.dropGraph(graph) : store.clear(graph);
        }),
      ),
      Match.tag('Named', 'All', (which) =>
        Effect.gen(function* () {
          const graphs = yield* Stream.runCollect(store.graphs);
          yield* Effect.forEach(
            graphs,
            (graph) => (drop ? store.dropGraph(graph) : store.clear(graph)),
            {
              concurrency: 1,
              discard: true,
            },
          );
          if (Predicate.isTagged(which, 'All')) yield* store.clear(Term.defaultGraph);
        }),
      ),
      Match.exhaustive,
    );

  const transfer = (
    op: Ast.TransferOperation,
  ): Effect.Effect<void, UpdateError | Store.StoreError> =>
    op.source.key === op.destination.key
      ? Effect.void
      : Effect.flatMap(
          graphExists(op.source),
          (exists): Effect.Effect<void, UpdateError | Store.StoreError> =>
            exists
              ? copyGraph(op)
              : op.silent
                ? Effect.void
                : updateFailed(`Graph <${op.source.value}> does not exist`),
        );

  const copyGraph = (op: Ast.TransferOperation) =>
    Effect.gen(function* () {
      const quads = yield* graphQuads(op.source);
      const { source, destination } = op;
      if (!Predicate.isTagged(op, 'Add')) {
        if (Term.isDefaultGraph(destination)) yield* store.clear(Term.defaultGraph);
        else yield* store.dropGraph(destination);
      }
      if (Term.isNamedNode(destination)) yield* store.createGraph(destination);
      yield* store.insert(
        quads.map((quad) => new Term.Quad(quad.subject, quad.predicate, quad.object, destination)),
      );
      if (Predicate.isTagged(op, 'Move')) {
        if (Term.isDefaultGraph(source)) yield* store.clear(Term.defaultGraph);
        else yield* store.dropGraph(source);
      }
    });

  const modify = (
    op: Ast.ModifyOperation,
    where: Algebra.Operation,
    baseIri: Option.Option<string>,
    request: RequestOptions,
  ) =>
    Effect.gen(function* () {
      const dataset: Store.DatasetSpec =
        op.using !== undefined
          ? { defaultGraph: op.using.default, namedGraphs: op.using.named }
          : op.with !== undefined
            ? { defaultGraph: [op.with], namedGraphs: 'all' }
            : (request.dataset ?? defaultDataset);
      const env = makeEnv(dataset, baseIri);
      const input = yield* optimize(prebind(where, request), env);
      const solutions = yield* Stream.runCollect(Evaluator.evaluate(input, env));
      const target: Term.Graph = op.with ?? Term.defaultGraph;
      const deletes = solutions.flatMap((solution) => instantiate(op.delete, solution, target));
      const inserts = solutions.flatMap((solution) => instantiate(op.insert, solution, target));
      yield* store.delete(deletes);
      yield* store.insert(inserts);
    });

  const executeOperation = (
    op: Ast.UpdateOperation,
    baseIri: Option.Option<string>,
    request: RequestOptions,
  ): Effect.Effect<void, SparqlError> => {
    return Match.value(op).pipe(
      Match.tag('InsertData', (insertDataOperation): Effect.Effect<void, SparqlError> =>
        store.insert(freshBlankNodes(insertDataOperation.quads)),
      ),
      Match.tag('DeleteData', (deleteDataOperation) => store.delete(deleteDataOperation.quads)),
      Match.tag('DeleteWhere', (deleteWhereOperation) =>
        modify(
          {
            _tag: 'Modify',
            delete: deleteWhereOperation.patterns,
            insert: [],
            where: { _tag: 'Group', patterns: [] },
          },
          quadPatternsToAlgebra(deleteWhereOperation.patterns),
          baseIri,
          request,
        ),
      ),
      Match.tag('Modify', (modifyOperation) =>
        modify(
          modifyOperation,
          Translate.translatePattern(modifyOperation.where),
          baseIri,
          request,
        ),
      ),
      Match.tag('Load', (loadOperation) => {
        const loader = options.load;
        if (loader === undefined) {
          return loadOperation.silent
            ? Effect.void
            : updateFailed('LOAD is not supported (no loader configured)');
        }
        const destination: Term.Graph = loadOperation.destination ?? Term.defaultGraph;
        const load = Effect.flatMap(loader(loadOperation.source), (quads) =>
          store.insert(
            globalThis.Array.from(
              quads,
              (quad) => new Term.Quad(quad.subject, quad.predicate, quad.object, destination),
            ),
          ),
        );
        return loadOperation.silent ? Effect.ignore(load) : load;
      }),
      Match.tag('Clear', (clearOperation) =>
        clearTarget(clearOperation.target, clearOperation.silent, false),
      ),
      Match.tag('Drop', (dropOperation) =>
        clearTarget(dropOperation.target, dropOperation.silent, true),
      ),
      Match.tag('Create', (createOperation) =>
        Effect.flatMap(
          store.hasGraph(createOperation.graph),
          (exists): Effect.Effect<void, SparqlError> =>
            exists
              ? createOperation.silent
                ? Effect.void
                : updateFailed(`Graph <${createOperation.graph.value}> already exists`)
              : store.createGraph(createOperation.graph),
        ),
      ),
      Match.tag('Add', 'Move', 'Copy', (transferOperation) => transfer(transferOperation)),
      Match.exhaustive,
    );
  };

  const update: SparqlEngineShape['update'] = (input, request = noRequest) =>
    Effect.gen(function* () {
      const ast = Predicate.isString(input)
        ? yield* Parser.parseUpdate(input, parseOptionsFor(request))
        : input;
      const baseIri = baseIriFor(request, ast.prologue);
      yield* Effect.annotateCurrentSpan('sparql.update.operations', ast.operations.length);
      yield* store.transaction(
        Effect.forEach(ast.operations, (op) => executeOperation(op, baseIri, request), {
          concurrency: 1,
          discard: true,
        }),
      );
    }).pipe(Effect.withSpan('SparqlEngine.update', { attributes: textAttributes(input) }));

  const evaluate: SparqlEngineShape['evaluate'] = (op, request = noRequest) =>
    Evaluator.evaluate(
      prebind(op, request),
      makeEnv(request.dataset ?? defaultDataset, baseIriFor(request)),
    );

  return { query, select, ask, construct, update, evaluate };
};

/**
 * A layer providing the engine over the `QuadStore` service.
 *
 * @since 0.1.0
 * @category layers
 */
export const layer = (options?: EngineOptions): Layer.Layer<SparqlEngine, never, Store.QuadStore> =>
  Layer.effect(
    SparqlEngine,
    Effect.map(Effect.service(Store.QuadStore), (store) => make(store, options)),
  );

/**
 * A layer providing the engine together with an in-memory store.
 *
 * @since 0.1.0
 * @category layers
 */
export const layerMemory = (options?: EngineOptions): Layer.Layer<SparqlEngine | Store.QuadStore> =>
  layer(options).pipe(Layer.provideMerge(Store.layerMemory()));

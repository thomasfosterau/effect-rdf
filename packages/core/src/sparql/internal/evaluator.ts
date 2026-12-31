/**
 * The generic, streaming evaluator of the SPARQL algebra over a `QuadStore`.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Stream from 'effect/Stream';
import * as Term from '../../Term.ts';
import type * as Algebra from '../Algebra.ts';
import type * as Ast from '../Ast.ts';
import * as B from '../Bindings.ts';
import { EvaluationError } from '../Errors.ts';
import * as Expression from '../Expression.ts';
import type * as Store from '../Store.ts';
import { bindable, isUnit } from './bindJoin.ts';
import * as StringMap from './stringMap.ts';
import * as V from './values.ts';

type Bindings = B.Bindings;

/**
 * A handler for `SERVICE` patterns (federated queries).
 */
export type ServiceHandler = (
  endpoint: Term.NamedNode,
  service: Algebra.Service,
  env: Env,
) => Stream.Stream<Bindings, EvaluationError | Store.StoreError>;

export interface Env {
  readonly store: Store.QuadStoreShape;
  readonly dataset: Store.DatasetSpec;
  readonly graph: Store.ActiveGraph;
  /** The context solution (μctx) flowing into EXISTS patterns. */
  readonly context: Bindings;
  readonly expr: Expression.Context;
  /** Whether only the first few solutions are likely to be read. */
  readonly short: boolean;
  /** The handler for `SERVICE` patterns, if federation is configured. */
  readonly service: Option.Option<ServiceHandler>;
}

export type Err = Store.StoreError | EvaluationError;
type S = Stream.Stream<Bindings, Err>;

// -----------------------------------------------------------------------------
// Pattern matching
// -----------------------------------------------------------------------------

type PatternTerm = Ast.TermPattern | Term.Term;

/**
 * Substitutes bound variables: the ground term, or `None` while a variable
 * is unbound. Plain branches rather than `Match`: it runs for every term of
 * every triple pattern per solution.
 */
const ground = (patternTerm: PatternTerm, bindings: Bindings): Option.Option<Term.GroundTerm> => {
  if (Term.isVariable(patternTerm))
    return Option.fromUndefinedOr(bindings.map.get(patternTerm.value));
  if (Term.isTriple(patternTerm)) {
    const firstOption = ground(patternTerm.subject, bindings);
    if (Option.isNone(firstOption)) return firstOption;
    const secondOption = ground(patternTerm.predicate, bindings);
    if (Option.isNone(secondOption)) return secondOption;
    const thirdOption = ground(patternTerm.object, bindings);
    if (Option.isNone(thirdOption)) return thirdOption;
    // Unchanged components keep the triple pattern ground; otherwise substitution keeps each
    // position's kind.
    return patternTerm.subject === firstOption.value &&
      patternTerm.predicate === secondOption.value &&
      patternTerm.object === thirdOption.value
      ? Option.some(patternTerm)
      : Option.some(
          Term.triple<any, any, any>(firstOption.value, secondOption.value, thirdOption.value),
        );
  }
  return Term.isDefaultGraph(patternTerm) ? Option.none() : Option.some(patternTerm);
};

/**
 * Unifies a pattern term with a value, extending `map`; false on mismatch.
 * Plain branches rather than `Match`: it runs for every matched quad.
 */
const unify = (
  patternTerm: PatternTerm,
  value: Term.GroundTerm,
  map: Map<string, Term.GroundTerm>,
): boolean => {
  if (Term.isVariable(patternTerm)) {
    const bound = map.get(patternTerm.value);
    if (bound !== undefined) return bound.key === value.key;
    map.set(patternTerm.value, value);
    return true;
  }
  if (Term.isTriple(patternTerm)) {
    return (
      Term.isTriple(value) &&
      unify(patternTerm.subject, value.subject, map) &&
      unify(patternTerm.predicate, value.predicate, map) &&
      unify(patternTerm.object, value.object, map)
    );
  }
  return patternTerm.key === value.key;
};

const dedupeTriples = (quads: Stream.Stream<Term.Quad, Store.StoreError>) =>
  Stream.suspend(() => {
    const seen = StringMap.emptySet();
    return Stream.filter(quads, (quad) => {
      const key = `${quad.subject.key} ${quad.predicate.key} ${quad.object.key}`;
      if (seen.has(key)) return false;
      seen.set(key, true);
      return true;
    });
  });

/** Matches a quad pattern (without graph) in the active graph. */
export const matchQuads = (
  env: Env,
  pattern: Omit<Store.QuadPattern, 'graph'>,
): Stream.Stream<Term.Quad, Store.StoreError> => {
  const active = env.graph;
  if (Predicate.isTagged(active, 'NamedGraph')) {
    return env.store.match({ ...pattern, graph: active.graph });
  }
  const def = env.dataset.defaultGraph;
  if (def === 'default') return env.store.match({ ...pattern, graph: Term.defaultGraph });
  if (def === 'union') return dedupeTriples(env.store.match({ ...pattern, graph: undefined }));
  if (!Array.isReadonlyArrayNonEmpty(def)) return Stream.empty;
  if (def.length === 1) return env.store.match({ ...pattern, graph: Array.headNonEmpty(def) });
  return dedupeTriples(concatAll(def.map((graph) => env.store.match({ ...pattern, graph }))));
};

const concatAll = <A, X>(streams: ReadonlyArray<Stream.Stream<A, X>>): Stream.Stream<A, X> =>
  Array.isReadonlyArrayEmpty(streams)
    ? Stream.empty
    : streams.reduce((accumulated, stream) => Stream.concat(accumulated, stream));

interface GroundPattern {
  readonly pattern: Ast.TriplePattern;
  readonly quad: Omit<Store.QuadPattern, 'graph'>;
  readonly unifyS: boolean;
  readonly unifyP: boolean;
  readonly unifyO: boolean;
}

const groundPattern = (pattern: Ast.TriplePattern, bindings: Bindings): GroundPattern => {
  const firstOption = ground(pattern.subject, bindings);
  const secondOption = ground(pattern.predicate, bindings);
  const thirdOption = ground(pattern.object, bindings);
  return {
    pattern,
    quad: {
      subject: Option.getOrUndefined(firstOption),
      predicate: Option.getOrUndefined(secondOption),
      object: Option.getOrUndefined(thirdOption),
    },
    unifyS: Option.isNone(firstOption),
    unifyP: Option.isNone(secondOption),
    unifyO: Option.isNone(thirdOption),
  };
};

/** Extends `b` with a matching quad's terms, or fails where a variable repeats with another value. */
const bindQuad = (
  group: GroundPattern,
  bindings: Bindings,
  quad: Term.Quad,
): Result.Result<Bindings, undefined> => {
  const map = StringMap.copy(bindings.map);
  if (
    (!group.unifyS || unify(group.pattern.subject, quad.subject, map)) &&
    (!group.unifyP || unify(group.pattern.predicate, quad.predicate, map)) &&
    (!group.unifyO || unify(group.pattern.object, quad.object, map))
  ) {
    return Result.succeed(new B.Bindings(map));
  }
  return Result.fail(undefined);
};

const matchTriple = (pattern: Ast.TriplePattern, env: Env, bindings: Bindings): S => {
  const groundPatternResult = groundPattern(pattern, bindings);
  return matchQuads(env, groundPatternResult.quad).pipe(
    Stream.filterMap((quad) => bindQuad(groundPatternResult, bindings, quad)),
  );
};

/** The one graph a pattern reads, when it needs no deduplication across graphs. */
const singleGraph = (env: Env): Option.Option<Term.Graph> => {
  const active = env.graph;
  if (Predicate.isTagged(active, 'NamedGraph')) return Option.some(active.graph);
  const def = env.dataset.defaultGraph;
  if (def === 'default') return Option.some(Term.defaultGraph);
  if (def === 'union' || def.length !== 1) return Option.none();
  return Array.head(def);
};

/** A pattern being joined: the solution it extends and the quads left to try. */
interface JoinLevel {
  readonly group: GroundPattern;
  readonly bindings: Bindings;
  readonly quads: Iterator<Term.Quad>;
}

/**
 * The solutions of the patterns joined in order, enumerated lazily and depth
 * first. One iterator over a stack of levels, as nested `Iterable.flatMap`s
 * cost more per solution than the index lookups do.
 */
const joinSnapshot = (
  match: (pattern: Store.QuadPattern) => Iterable<Term.Quad>,
  graph: Term.Graph,
  patterns: Array.NonEmptyReadonlyArray<Ast.TriplePattern>,
  initial: Bindings,
): Iterable<Bindings> => {
  const open = (pattern: Ast.TriplePattern, bindings: Bindings): JoinLevel => {
    const group = groundPattern(pattern, bindings);
    return { group, bindings, quads: match({ ...group.quad, graph })[Symbol.iterator]() };
  };
  return {
    [Symbol.iterator]: () => {
      const levels: Array<JoinLevel> = [open(Array.headNonEmpty(patterns), initial)];
      return {
        next: (): IteratorResult<Bindings> => {
          for (;;) {
            const level = levels[levels.length - 1];
            if (level === undefined) return { done: true, value: undefined };
            const quad = level.quads.next();
            if (quad.done === true) {
              levels.pop();
              continue;
            }
            const bound = bindQuad(level.group, level.bindings, quad.value);
            if (Result.isFailure(bound)) continue;
            const pattern = patterns[levels.length];
            if (pattern === undefined) return { done: false, value: bound.success };
            levels.push(open(pattern, bound.success));
          }
        },
      };
    },
  };
};

/** The most solutions a snapshot join computes before passing them on. */
const SNAPSHOT_CHUNK = 1024;

/**
 * The same under a `LIMIT`, an `ASK` or an `EXISTS`, which often need only a
 * few solutions: the rest of a chunk is computed for nothing.
 */
const SHORT_CHUNK = 64;

/**
 * Yields to other fibers after each full chunk. A snapshot is enumerated
 * synchronously, so without this a large join holds the thread for seconds,
 * keeping other requests waiting and timeouts from firing. A chunk that is
 * not full ends its stream, so the small joins of a bind join don't pay.
 */
const yieldPerChunk = (stream: S, chunkSize: number): S =>
  Stream.mapArrayEffect(stream, (chunk) =>
    chunk.length < chunkSize ? Effect.succeed(chunk) : Effect.as(Effect.yieldNow, chunk),
  );

const evalBgp = (patterns: ReadonlyArray<Ast.TriplePattern>, env: Env, initial: Bindings): S => {
  const snapshot = env.store.snapshotMatcher;
  const graph = singleGraph(env);
  if (snapshot !== undefined && Option.isSome(graph) && Array.isReadonlyArrayNonEmpty(patterns)) {
    const chunkSize = env.short ? SHORT_CHUNK : SNAPSHOT_CHUNK;
    // One snapshot for the whole pattern, enumerated without a stream per solution.
    return Stream.unwrap(
      Effect.map(snapshot, (match) =>
        yieldPerChunk(
          Stream.fromIterable(joinSnapshot(match, graph.value, patterns, initial), { chunkSize }),
          chunkSize,
        ),
      ),
    );
  }
  const start: S = Stream.succeed(initial);
  return patterns.reduce(
    (stream, pattern) => Stream.flatMap(stream, (bindings) => matchTriple(pattern, env, bindings)),
    start,
  );
};

// -----------------------------------------------------------------------------
// Property paths
// -----------------------------------------------------------------------------

type E<A> = Effect.Effect<A, Store.StoreError>;

/** `Effect.forEach` in order, concatenating each element's results. */
const forEachFlat = <A, B>(
  items: Iterable<A>,
  transform: (a: A) => E<ReadonlyArray<B>>,
): E<ReadonlyArray<B>> =>
  Effect.map(Effect.forEach(items, transform, { concurrency: 1 }), (lists) => lists.flat());

const collect = (
  env: Env,
  pattern: Omit<Store.QuadPattern, 'graph'>,
): E<ReadonlyArray<Term.Quad>> => {
  const snapshot = env.store.snapshotMatcher;
  const graph = singleGraph(env);
  // Without a stream: a path closure collects the matches of every node it reaches.
  return snapshot !== undefined && Option.isSome(graph)
    ? Effect.map(snapshot, (match) =>
        globalThis.Array.from(match({ ...pattern, graph: graph.value })),
      )
    : Stream.runCollect(matchQuads(env, pattern));
};

const iriValueSet = (list: ReadonlyArray<Term.NamedNode>) =>
  StringMap.setOf(list.map((namedNode) => namedNode.value));

const distinctTerms = (terms: ReadonlyArray<Term.GroundTerm>): Array<Term.GroundTerm> => {
  const seen = StringMap.empty<Term.GroundTerm>();
  terms.forEach((term) => {
    if (!seen.has(term.key)) seen.set(term.key, term);
  });
  return globalThis.Array.from(seen.values());
};

/** Nodes reachable from `start` by `path` (forward) or reaching `start` (backward); a bag. */
const pathFrom = (
  env: Env,
  path: Ast.Path,
  start: Term.GroundTerm,
  forward: boolean,
): E<ReadonlyArray<Term.GroundTerm>> => {
  return Match.value(path).pipe(
    Match.tag('PathLink', (link) =>
      Effect.map(
        collect(
          env,
          forward
            ? { subject: start, predicate: link.iri }
            : { predicate: link.iri, object: start },
        ),
        (qs) => qs.map((quad) => (forward ? quad.object : quad.subject)),
      ),
    ),
    Match.tag('PathInverse', (inv) => pathFrom(env, inv.path, start, !forward)),
    Match.tag('PathSequence', (seq) => {
      const steps = forward ? seq.paths : seq.paths.toReversed();
      return Effect.reduce(
        steps,
        (): ReadonlyArray<Term.GroundTerm> => [start],
        (frontier, step) =>
          forEachFlat(frontier, (groundTerm) => pathFrom(env, step, groundTerm, forward)),
      );
    }),
    Match.tag('PathAlternative', (alt) =>
      forEachFlat(alt.paths, (part) => pathFrom(env, part, start, forward)),
    ),
    Match.tag('PathZeroOrOne', (opt) =>
      Effect.map(pathFrom(env, opt.path, start, forward), (ns) => distinctTerms([start, ...ns])),
    ),
    Match.tag('PathZeroOrMore', 'PathOneOrMore', (rep) =>
      closure(env, rep.path, start, forward, Predicate.isTagged(rep, 'PathZeroOrMore')),
    ),
    Match.tag('PathNegated', (neg) => {
      const parts: Array<E<ReadonlyArray<Term.GroundTerm>>> = [];
      if (Array.isReadonlyArrayNonEmpty(neg.iris) || Array.isReadonlyArrayEmpty(neg.inverse)) {
        const ex = iriValueSet(neg.iris);
        parts.push(
          Effect.map(collect(env, forward ? { subject: start } : { object: start }), (qs) =>
            qs
              .filter((quad) => !ex.has(quad.predicate.value))
              .map((quad) => (forward ? quad.object : quad.subject)),
          ),
        );
      }
      if (Array.isReadonlyArrayNonEmpty(neg.inverse)) {
        const ex = iriValueSet(neg.inverse);
        parts.push(
          Effect.map(collect(env, forward ? { object: start } : { subject: start }), (qs) =>
            qs
              .filter((quad) => !ex.has(quad.predicate.value))
              .map((quad) => (forward ? quad.subject : quad.object)),
          ),
        );
      }
      return Effect.map(Effect.all(parts, { concurrency: 1 }), (lists) => lists.flat());
    }),
    Match.exhaustive,
  );
};

const closure = (
  env: Env,
  path: Ast.Path,
  start: Term.GroundTerm,
  forward: boolean,
  includeStart: boolean,
): E<ReadonlyArray<Term.GroundTerm>> =>
  Effect.suspend(() => {
    const visited = StringMap.empty<Term.GroundTerm>();
    if (includeStart) visited.set(start.key, start);
    const expanded = StringMap.emptySet();
    /** Expands the frontier's unexpanded nodes, then the nodes they newly reach. */
    const expand = (frontier: ReadonlyArray<Term.GroundTerm>): E<void> => {
      if (Array.isReadonlyArrayEmpty(frontier)) return Effect.void;
      const next: Array<Term.GroundTerm> = [];
      const unexpanded = frontier.filter((groundTerm) => {
        if (expanded.has(groundTerm.key)) return false;
        expanded.set(groundTerm.key, true);
        return true;
      });
      return Effect.forEach(
        unexpanded,
        (groundTerm) =>
          Effect.map(pathFrom(env, path, groundTerm, forward), (reached) =>
            reached.forEach((match) => {
              if (!visited.has(match.key)) {
                visited.set(match.key, match);
                next.push(match);
              }
            }),
          ),
        { concurrency: 1, discard: true },
      ).pipe(Effect.flatMap(() => expand(next)));
    };
    return Effect.map(expand([start]), () => globalThis.Array.from(visited.values()));
  });

/** All nodes (subjects and objects) of the active graph. */
const allNodes = (env: Env): E<ReadonlyArray<Term.GroundTerm>> =>
  Effect.map(collect(env, {}), (qs) =>
    distinctTerms(qs.flatMap((quad) => [quad.subject, quad.object])),
  );

const pathAll = (
  env: Env,
  path: Ast.Path,
): E<ReadonlyArray<readonly [Term.GroundTerm, Term.GroundTerm]>> => {
  return Match.value(path).pipe(
    Match.tag('PathLink', (link): E<ReadonlyArray<readonly [Term.GroundTerm, Term.GroundTerm]>> =>
      Effect.map(collect(env, { predicate: link.iri }), (qs) =>
        qs.map((quad) => [quad.subject, quad.object] as const),
      ),
    ),
    Match.tag('PathInverse', (inv) =>
      Effect.map(pathAll(env, inv.path), (ps) =>
        ps.map(
          ([firstGroundTerm, secondGroundTerm]) => [secondGroundTerm, firstGroundTerm] as const,
        ),
      ),
    ),
    Match.tag('PathSequence', (seq) => {
      const [first, ...rest] = seq.paths;
      // A parsed sequence has at least two steps.
      if (first === undefined) return Effect.succeed([]);
      return Effect.flatMap(pathAll(env, first), (pairs) =>
        forEachFlat(pairs, ([firstGroundTerm, secondGroundTerm]) =>
          Effect.map(
            Array.isReadonlyArrayEmpty(rest)
              ? Effect.succeed([secondGroundTerm])
              : pathFrom(env, { _tag: 'PathSequence', paths: rest }, secondGroundTerm, true),
            (ys) => ys.map((groundTerm) => [firstGroundTerm, groundTerm] as const),
          ),
        ),
      );
    }),
    Match.tag('PathAlternative', (alt) => forEachFlat(alt.paths, (part) => pathAll(env, part))),
    Match.tag('PathNegated', (neg) => {
      const out: Array<E<ReadonlyArray<readonly [Term.GroundTerm, Term.GroundTerm]>>> = [];
      if (Array.isReadonlyArrayNonEmpty(neg.iris) || Array.isReadonlyArrayEmpty(neg.inverse)) {
        const ex = iriValueSet(neg.iris);
        out.push(
          Effect.map(collect(env, {}), (qs) =>
            qs
              .filter((quad) => !ex.has(quad.predicate.value))
              .map((quad) => [quad.subject, quad.object] as const),
          ),
        );
      }
      if (Array.isReadonlyArrayNonEmpty(neg.inverse)) {
        const ex = iriValueSet(neg.inverse);
        out.push(
          Effect.map(collect(env, {}), (qs) =>
            qs
              .filter((quad) => !ex.has(quad.predicate.value))
              .map((quad) => [quad.object, quad.subject] as const),
          ),
        );
      }
      return Effect.map(Effect.all(out, { concurrency: 1 }), (lists) => lists.flat());
    }),
    Match.orElse((part) =>
      Effect.flatMap(allNodes(env), (nodes) =>
        forEachFlat(nodes, (groundTerm) =>
          Effect.map(pathFrom(env, part, groundTerm, true), (ys) =>
            ys.map((other) => [groundTerm, other] as const),
          ),
        ),
      ),
    ),
  );
};

/** Whether a path can match with zero length. */
const nullable: (path: Ast.Path) => boolean = Match.type<Ast.Path>().pipe(
  Match.tag('PathZeroOrMore', 'PathZeroOrOne', () => true),
  Match.tag('PathInverse', (pathInverse) => nullable(pathInverse.path)),
  Match.tag('PathSequence', (pathSequence) => pathSequence.paths.every(nullable)),
  Match.tag('PathAlternative', (pathAlternative) => pathAlternative.paths.some(nullable)),
  Match.orElse(() => false),
);

const isGraphNode = (env: Env, term: Term.GroundTerm): E<boolean> =>
  Effect.map(
    Effect.all(
      [
        Stream.runHead(matchQuads(env, { subject: term })),
        Stream.runHead(matchQuads(env, { object: term })),
      ],
      { concurrency: 1 },
    ),
    ([firstOption, secondOption]) => Option.isSome(firstOption) || Option.isSome(secondOption),
  );

const evalPath = (op: Algebra.Path, env: Env, initial: Bindings): S =>
  Stream.fromIterableEffect(
    Effect.gen(function* () {
      const firstOption = ground(op.subject, initial);
      const secondOption = ground(op.object, initial);
      const out: Array<Bindings> = [];
      // A variable endpoint ranges over the nodes of the graph only (the
      // zero-length case must not produce terms that are not in the graph),
      // so an endpoint bound by an outer solution must be a graph node.
      if (nullable(op.path)) {
        const endpoints = [
          [op.subject, firstOption],
          [op.object, secondOption],
        ] as const;
        const outsideGraph = yield* Effect.findFirst(endpoints, ([term, value]) =>
          Option.isSome(value) && !Term.isNamedNode(term) && !Term.isLiteral(term)
            ? Effect.map(isGraphNode(env, value.value), (isNode) => !isNode)
            : Effect.succeed(false),
        );
        if (Option.isSome(outsideGraph)) return out;
      }
      const emit = (left: Term.GroundTerm, right: Term.GroundTerm) => {
        const map = StringMap.copy(initial.map);
        if (unify(op.subject, left, map) && unify(op.object, right, map))
          out.push(new B.Bindings(map));
      };
      if (Option.isSome(firstOption)) {
        const from = firstOption.value;
        const ys = yield* pathFrom(env, op.path, from, true);
        ys.forEach((groundTerm) => emit(from, groundTerm));
      } else if (Option.isSome(secondOption)) {
        const to = secondOption.value;
        const xs = yield* pathFrom(env, op.path, to, false);
        xs.forEach((groundTerm) => emit(groundTerm, to));
      } else {
        const pairs = yield* pathAll(env, op.path);
        pairs.forEach(([firstGroundTerm, secondGroundTerm]) =>
          emit(firstGroundTerm, secondGroundTerm),
        );
      }

      return out;
    }),
  );

// -----------------------------------------------------------------------------
// Expressions with EXISTS
// -----------------------------------------------------------------------------

const collectExists: (e: Algebra.Expression, out: Array<Algebra.ExistsExpression>) => void =
  Match.fn(
    (expression: Algebra.Expression, _out: Array<Algebra.ExistsExpression>) => expression,
  ).pipe(
    Match.tag('Exists', (existsExpression, _e, out) => {
      out.push(existsExpression);
    }),
    Match.tag('Operation', 'FunctionCall', (call, _e, out) =>
      call.args.forEach((arg) => collectExists(arg, out)),
    ),
    Match.orElse(() => undefined),
  );

/**
 * Prepares an expression for evaluation: returns a function producing the
 * expression context for a solution (precomputing EXISTS patterns).
 */
const prepare = (
  expression: Algebra.Expression,
  env: Env,
): ((b: Bindings) => Effect.Effect<Expression.Context, Err>) => {
  const nodes: Array<Algebra.ExistsExpression> = [];
  collectExists(expression, nodes);
  if (Array.isReadonlyArrayEmpty(nodes)) return () => Effect.succeed(env.expr);
  return (bindings) =>
    Effect.map(
      Effect.forEach(
        nodes,
        (node) =>
          Effect.map(
            Stream.runHead(evaluate(node.input, { ...env, context: bindings, short: true })),
            Option.isSome,
          ),
        { concurrency: 1 },
      ),
      (results) => {
        // By identity: each `EXISTS` node of the expression and its result.
        const table = new WeakMap<Algebra.ExistsExpression, boolean>();
        Array.zip(nodes, results).forEach(([existsExpression, flag]) =>
          table.set(existsExpression, flag),
        );
        return {
          ...env.expr,
          exists: (existsExpression: Algebra.ExistsExpression) =>
            table.get(existsExpression) ?? false,
        };
      },
    );
};

const filterStream = (stream: S, expression: Algebra.Expression, env: Env): S => {
  const ctxFor = prepare(expression, env);
  if (!Algebra_containsExists(expression)) {
    return Stream.filter(stream, (bindings) => Expression.test(expression, bindings, env.expr));
  }
  return Stream.filterEffect(stream, (bindings) =>
    Effect.map(ctxFor(bindings), (ctx) => Expression.test(expression, bindings, ctx)),
  );
};

const Algebra_containsExists = (expression: Algebra.Expression): boolean => {
  const out: Array<Algebra.ExistsExpression> = [];
  collectExists(expression, out);
  return Array.isReadonlyArrayNonEmpty(out);
};

// -----------------------------------------------------------------------------
// Joins
// -----------------------------------------------------------------------------

/**
 * Evaluates a bindable operator with an initial solution. Plain branches
 * rather than `Match`: a bind join runs it once per solution of its left
 * side.
 */
const evalWith = (op: Algebra.Operation, env: Env, initial: Bindings): S => {
  if (Predicate.isTagged(op, 'Bgp')) return evalBgp(op.patterns, env, initial);
  if (Predicate.isTagged(op, 'Path')) return evalPath(op, env, initial);
  if (Predicate.isTagged(op, 'Join')) {
    return Stream.flatMap(evalWith(op.left, env, initial), (bindings) =>
      evalWith(op.right, env, bindings),
    );
  }
  if (Predicate.isTagged(op, 'Service')) return evalBoundService(op, env, initial);
  return Stream.die(new Cause.IllegalArgumentError('not bindable'));
};

/** An index of solutions by the values of the variables bound in all of them. */
/** The index key of a solution: its terms for `vars`, all of which it binds. */
const indexKey = (sig: string, vars: ReadonlyArray<string>, bindings: Bindings): string =>
  `${sig}#${vars.map((value) => bindings.map.get(value)?.key ?? '').join('\u0001')}`;

class SolutionIndex {
  readonly keyVars: ReadonlyArray<string>;
  readonly buckets = StringMap.empty<Array<Bindings>>();
  readonly all: ReadonlyArray<Bindings>;
  constructor(solutions: ReadonlyArray<Bindings>) {
    this.all = solutions;
    const first = solutions[0];
    this.keyVars =
      first === undefined
        ? []
        : globalThis.Array.from(first.map.keys()).filter((value) =>
            solutions.every((solution) => solution.map.has(value)),
          );
  }
  candidates(bindings: Bindings): ReadonlyArray<Bindings> {
    const vars = this.keyVars.filter((keyVar) => bindings.map.has(keyVar));
    if (Array.isReadonlyArrayEmpty(vars)) return this.all;
    const sig = vars.join('|');
    const built = `${sig}#__built`;
    if (!this.buckets.has(built)) {
      this.buckets.set(built, []);
      this.all.forEach((state) => {
        const indexKeyText = indexKey(sig, vars, state);
        const list = this.buckets.get(indexKeyText);
        if (list === undefined) this.buckets.set(indexKeyText, [state]);
        else list.push(state);
      });
    }
    return this.buckets.get(indexKey(sig, vars, bindings)) ?? [];
  }
}

const materialize = (op: Algebra.Operation, env: Env) => Stream.runCollect(evaluate(op, env));

const evalJoin = (op: Algebra.Join, env: Env): S => {
  if (isUnit(op.left)) {
    return bindable(op.right)
      ? evalWith(op.right, env, env.context)
      : joinWith(Stream.succeed(env.context), op.right, env);
  }
  if (bindable(op.right)) {
    return Stream.flatMap(evaluate(op.left, env), (bindings) => evalWith(op.right, env, bindings));
  }
  return joinWith(evaluate(op.left, env), op.right, env);
};

const joinWith = (left: S, right: Algebra.Operation, env: Env): S =>
  Stream.unwrap(
    Effect.map(materialize(right, env), (rs) => {
      const index = new SolutionIndex(rs);
      return Stream.flatMap(left, (bindings) =>
        Stream.fromIterable(
          index.candidates(bindings).flatMap((candidate) => {
            const mergeResult = B.merge(bindings, candidate);
            return mergeResult === undefined ? [] : [mergeResult];
          }),
        ),
      );
    }),
  );

const keepAll: Effect.Effect<boolean, Err> = Effect.succeed(true);

/** Whether a solution passes an `OPTIONAL`'s filter. */
const keepWhere = (
  expression: Algebra.Expression,
  env: Env,
): ((b: Bindings) => Effect.Effect<boolean, Err>) => {
  const ctxFor = prepare(expression, env);
  return (bindings) =>
    Effect.map(ctxFor(bindings), (ctx) => Expression.test(expression, bindings, ctx));
};

const evalLeftJoin = (op: Algebra.LeftJoin, env: Env): S => {
  const left = isUnit(op.left) ? Stream.succeed(env.context) : evaluate(op.left, env);
  const expression = op.expression;
  const keep =
    expression === undefined
      ? (): Effect.Effect<boolean, Err> => keepAll
      : keepWhere(expression, env);
  const extend = (bindings: Bindings, matches: ReadonlyArray<Bindings>) =>
    Effect.map(Effect.filter(matches, keep), (kept) =>
      Array.isReadonlyArrayNonEmpty(kept) ? kept : [bindings],
    );
  if (bindable(op.right)) {
    return Stream.flatMap(left, (bindings) =>
      Stream.fromIterableEffect(
        Effect.flatMap(Stream.runCollect(evalWith(op.right, env, bindings)), (ms) =>
          extend(bindings, ms),
        ),
      ),
    );
  }
  return Stream.unwrap(
    Effect.map(materialize(op.right, env), (rs) => {
      const index = new SolutionIndex(rs);
      return Stream.flatMap(left, (bindings) => {
        const merged = index.candidates(bindings).flatMap((candidate) => {
          const mergeResult = B.merge(bindings, candidate);
          return mergeResult === undefined ? [] : [mergeResult];
        });
        return Stream.fromIterableEffect(extend(bindings, merged));
      });
    }),
  );
};

const evalMinus = (op: Algebra.Minus, env: Env): S =>
  Stream.unwrap(
    Effect.map(materialize(op.right, env), (rs) => {
      // A right solution outside `a`'s bucket differs from it on a variable
      // both bind, so it is incompatible and never removes `a`.
      const index = new SolutionIndex(rs);
      return Stream.filter(
        isUnit(op.left) ? Stream.succeed(env.context) : evaluate(op.left, env),
        (bindings) =>
          !index
            .candidates(bindings)
            .some(
              (candidate) =>
                B.sharesVariable(bindings, candidate) && B.compatible(bindings, candidate),
            ),
      );
    }),
  );

// -----------------------------------------------------------------------------
// Graphs
// -----------------------------------------------------------------------------

const namedGraphs = (env: Env): E<ReadonlyArray<Term.NamedNode | Term.BlankNode>> =>
  env.dataset.namedGraphs === 'all'
    ? Stream.runCollect(env.store.graphs)
    : Effect.succeed(env.dataset.namedGraphs);

const isNamedGraph = (env: Env, name: Term.NamedNode): E<boolean> =>
  env.dataset.namedGraphs === 'all'
    ? env.store.hasGraph(name)
    : Effect.succeed(env.dataset.namedGraphs.some((graph) => graph.key === name.key));

const evalGraph = (op: Algebra.Graph, env: Env): S => {
  const name = op.name;
  if (Term.isNamedNode(name)) {
    return Stream.unwrap(
      Effect.map(isNamedGraph(env, name), (exists) =>
        exists
          ? evaluate(op.input, { ...env, graph: { _tag: 'NamedGraph', graph: name } })
          : Stream.empty,
      ),
    );
  }
  const variable = name.value;
  return Stream.unwrap(
    Effect.map(namedGraphs(env), (graphs) =>
      concatAll(
        graphs.map((graph) =>
          evaluate(op.input, { ...env, graph: { _tag: 'NamedGraph', graph } }).pipe(
            Stream.filterMap((bindings) => {
              const mergeResult = B.merge(
                bindings,
                new B.Bindings(StringMap.fromEntries([[variable, graph]])),
              );
              return mergeResult === undefined
                ? Result.fail(undefined)
                : Result.succeed(mergeResult);
            }),
          ),
        ),
      ),
    ),
  );
};

// -----------------------------------------------------------------------------
// Grouping and aggregation
// -----------------------------------------------------------------------------

const integerLiteral = (count: number): Term.Literal =>
  new Term.Literal(String(count), V.dt.integer);

/** An aggregate over a group's members; `None` leaves it unbound. */
const aggregateValue = (
  agg: Algebra.Aggregate,
  members: ReadonlyArray<Bindings>,
  env: Env,
): Option.Option<Term.GroundTerm> => {
  if (agg.expression === '*') {
    if (agg.name !== 'COUNT') return Option.none();
    const size = agg.distinct
      ? StringMap.setOf(members.map((member) => member.key)).size
      : members.length;
    return Option.some(integerLiteral(size));
  }
  const expr = agg.expression;
  const evaluated = members.map((member) =>
    Option.fromUndefinedOr(Expression.evaluateOrUndefined(expr, member, env.expr)),
  );
  // With DISTINCT, the first of each value (an error, `None`, counting as one value).
  const seen = StringMap.emptySet();
  const values = agg.distinct
    ? evaluated.filter((option) => {
        const key = Option.isNone(option) ? '' : option.value.key;
        if (seen.has(key)) return false;
        seen.set(key, true);
        return true;
      })
    : evaluated;
  const defined = Array.getSomes(values);
  // An expression error in the aggregate leaves it unbound.
  return Option.flatten(
    Result.getSuccess(V.catchEvalFailure(() => aggregateOf(agg, values.length, defined))),
  );
};

const sum = (values: ReadonlyArray<Term.GroundTerm>): Term.GroundTerm =>
  values.reduce<Term.GroundTerm>((acc, value) => V.arithmetic('+', acc, value), integerLiteral(0));

/**
 * An aggregate of the values that evaluated (`defined`, of `count`
 * members); `None` leaves it unbound.
 */
const aggregateOf = (
  agg: Algebra.Aggregate,
  count: number,
  defined: ReadonlyArray<Term.GroundTerm>,
): Option.Option<Term.GroundTerm> => {
  const complete = defined.length === count;
  return Match.value(agg.name).pipe(
    Match.when('COUNT', () => Option.some(integerLiteral(defined.length))),
    Match.when('SUM', () => (complete ? Option.some(sum(defined)) : Option.none())),
    Match.when('AVG', (): Option.Option<Term.GroundTerm> => {
      if (!complete) return Option.none();
      if (Array.isReadonlyArrayEmpty(defined)) return Option.some(integerLiteral(0));
      return Option.some(V.arithmetic('/', sum(defined), integerLiteral(defined.length)));
    }),
    Match.when(Match.is('MIN', 'MAX'), (name) =>
      Option.map(Array.head(defined), (first) =>
        defined.slice(1).reduce((best, groundTerm) => {
          const compareTermsValue = V.compareTerms(groundTerm, best);
          return (name === 'MIN' ? compareTermsValue < 0 : compareTermsValue > 0)
            ? groundTerm
            : best;
        }, first),
      ),
    ),
    Match.when('SAMPLE', () => Array.head(defined)),
    Match.when('GROUP_CONCAT', (): Option.Option<Term.GroundTerm> => {
      if (!complete) return Option.none();
      const lits = defined.map((groundTerm) =>
        Term.isLiteral(groundTerm) ? groundTerm : V.fail('Not a literal'),
      );
      const sep = agg.separator ?? ' ';
      // GROUP_CONCAT always produces an xsd:string.
      return Option.some(V.simple(lits.map((lit) => lit.value).join(sep)));
    }),
    Match.exhaustive,
  );
};

/** A group of solutions: its key values (`None` where a key is unbound) and members. */
interface Group {
  readonly keys: ReadonlyArray<Option.Option<Term.GroundTerm>>;
  readonly members: Array<Bindings>;
}

/** Evaluates an expression per solution; `None` on errors. */
const evaluateOption = (
  expression: Algebra.Expression,
  bindings: Bindings,
  ctx: Expression.Context,
): Option.Option<Term.GroundTerm> =>
  Option.fromUndefinedOr(Expression.evaluateOrUndefined(expression, bindings, ctx));

const evalGroup = (op: Algebra.Group, env: Env): S =>
  Stream.fromIterableEffect(
    Effect.map(materialize(op.input, env), (solutions) => {
      const groups = StringMap.empty<Group>();
      solutions.forEach((solution) => {
        const keys = op.keys.map((key) => evaluateOption(key.expression, solution, env.expr));
        const id = keys.map((key) => (Option.isNone(key) ? '' : key.value.key)).join('\u0001');
        const group = groups.get(id);
        if (group === undefined) groups.set(id, { keys, members: [solution] });
        else group.members.push(solution);
      });
      if (groups.size === 0 && Array.isReadonlyArrayEmpty(op.keys))
        groups.set('', { keys: [], members: [] });
      return globalThis.Array.from(groups.values(), (group) => {
        const map = StringMap.empty<Term.GroundTerm>();
        Array.zip(op.keys, group.keys).forEach(([key, value]) => {
          if (Option.isSome(value)) map.set(key.variable.value, value.value);
        });
        op.aggregates.forEach((aggregate) => {
          const option = aggregateValue(aggregate.aggregate, group.members, env);
          if (Option.isSome(option)) map.set(aggregate.variable.value, option.value);
        });
        return new B.Bindings(map);
      });
    }),
  );

/** A solution with its `ORDER BY` keys (`None` where a key is unbound or an error). */
interface Keyed {
  readonly s: Bindings;
  readonly keys: ReadonlyArray<Option.Option<Term.GroundTerm>>;
}

const unbound = Option.none<Term.GroundTerm>();

const orderOf = (op: Algebra.OrderBy): Order.Order<Keyed> =>
  Order.make<Keyed>((left, right) => {
    // The first condition the solutions differ on decides.
    let order: -1 | 0 | 1 = 0;
    op.conditions.some((condition, index) => {
      const orderCompareValue = V.orderCompare(
        left.keys[index] ?? unbound,
        right.keys[index] ?? unbound,
      );
      if (orderCompareValue === 0) return false;
      order = orderCompareValue < 0 === condition.descending ? 1 : -1;
      return true;
    });
    return order;
  });

/**
 * The first `k` of `xs` in a stable sort by `order`, without sorting the
 * rest: a sorted buffer of at most `k`, each element inserted after its
 * equals.
 */
const topK = (
  xs: ReadonlyArray<Keyed>,
  order: Order.Order<Keyed>,
  position: number,
): Array<Keyed> => {
  const buffer: Array<Keyed> = [];
  xs.forEach((keyed) => {
    const last = buffer[buffer.length - 1];
    if (buffer.length >= position && (last === undefined || order(keyed, last) >= 0)) return;
    // The first position whose element sorts after `x`.
    let lo = 0;
    let hi = buffer.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const at = buffer[mid];
      if (at !== undefined && order(keyed, at) < 0) hi = mid;
      else lo = mid + 1;
    }
    buffer.splice(lo, 0, keyed);
    if (buffer.length > position) buffer.pop();
  });
  return buffer;
};

/** `ORDER BY`, keeping only the first `limit` solutions when one is given. */
const evalOrderBy = (op: Algebra.OrderBy, env: Env, limit?: number): S =>
  Stream.fromIterableEffect(
    Effect.map(materialize(op.input, env), (solutions) => {
      const keyed = solutions.map((solution): Keyed => ({
        s: solution,
        keys: op.conditions.map((condition) =>
          evaluateOption(condition.expression, solution, env.expr),
        ),
      }));
      const order = orderOf(op);
      const sorted =
        limit !== undefined && limit < keyed.length
          ? topK(keyed, order, limit)
          : Array.sort(keyed, order);
      return sorted.map((key) => key.s);
    }),
  );

const evalExtend = (op: Algebra.Extend, env: Env): S => {
  const name = op.variable.value;
  const ctxFor = prepare(op.expression, env);
  const input = isUnit(op.input) ? Stream.succeed(env.context) : evaluate(op.input, env);
  return Stream.mapEffect(input, (bindings) =>
    Effect.map(ctxFor(bindings), (ctx) => {
      if (bindings.map.has(name)) return bindings;
      const groundTerm = Expression.evaluateOrUndefined(op.expression, bindings, ctx);
      return groundTerm === undefined ? bindings : B.set(bindings, name, groundTerm);
    }),
  );
};

const runService = (op: Algebra.Service, env: Env, endpoint: Term.NamedNode): S => {
  const handler = env.service;
  const stream: S = Option.isNone(handler)
    ? Stream.fail(new EvaluationError({ message: `SERVICE <${endpoint.value}> is not supported` }))
    : handler.value(endpoint, op, env);
  return op.silent ? Stream.catchCause(stream, () => Stream.succeed(B.empty)) : stream;
};

const evalService = (op: Algebra.Service, env: Env): S => {
  const name = op.name;
  if (Term.isVariable(name)) {
    return Stream.fail(
      new EvaluationError({
        message: `SERVICE ?${name.value} needs the endpoint variable to be bound first`,
      }),
    );
  }
  return runService(op, env, name);
};

/**
 * `SERVICE ?endpoint { … }` with `?endpoint` bound by an earlier pattern:
 * the remote pattern is evaluated at the bound endpoint and joined with the
 * solution.
 */
const mergeWith = (initial: Bindings, solutions: S): S =>
  Stream.flatMap(solutions, (bindings) => {
    const mergeResult = B.merge(initial, bindings);
    return mergeResult === undefined ? Stream.empty : Stream.succeed(mergeResult);
  });

const evalBoundService = (op: Algebra.Service, env: Env, initial: Bindings): S => {
  const name = op.name;
  if (Term.isNamedNode(name)) {
    return mergeWith(initial, runService(op, env, name));
  }
  const endpoint = initial.map.get(name.value);
  if (!Term.isNamedNode(endpoint)) {
    return op.silent
      ? Stream.succeed(initial)
      : Stream.fail(
          new EvaluationError({
            message: `SERVICE ?${name.value} is not bound to an IRI`,
          }),
        );
  }
  return mergeWith(initial, runService(op, env, endpoint));
};

// -----------------------------------------------------------------------------
// Dispatcher
// -----------------------------------------------------------------------------

/** Evaluates an algebra operator, offering it to the store's query capability first. */
export const evaluate = (op: Algebra.Operation, env: Env): S => {
  const capability = env.store.query;
  if (capability !== undefined && env.context.size === 0) {
    const native = capability.evaluate(op, {
      dataset: env.dataset,
      activeGraph: env.graph,
      evaluate: (operation, activeGraph) =>
        evaluate(operation, activeGraph === undefined ? env : { ...env, graph: activeGraph }),
    });
    if (Option.isSome(native)) return native.value;
  }
  return evaluateGeneric(op, env);
};

const evalDistinct = (op: Algebra.Distinct | Algebra.Reduced, env: Env): S =>
  Stream.suspend(() => {
    const seen = StringMap.emptySet();
    return Stream.filter(evaluate(op.input, env), (bindings) => {
      const key = bindings.key;
      if (seen.has(key)) return false;
      seen.set(key, true);
      return true;
    });
  });

/**
 * The input of a `LIMIT`, with an `ORDER BY` directly under it (or under a
 * projection) cut to the first `offset + limit` solutions instead of fully
 * sorted.
 */
const sliceInput = (op: Algebra.Slice, env: Env): S => {
  const input = op.input;
  // A store that evaluates operators itself may claim the `ORDER BY`.
  if (op.limit === undefined || env.store.query !== undefined) return evaluate(input, env);
  const position = op.offset + op.limit;
  if (Predicate.isTagged(input, 'OrderBy')) return evalOrderBy(input, env, position);
  if (Predicate.isTagged(input, 'Project') && Predicate.isTagged(input.input, 'OrderBy')) {
    const names = input.variables.map((variable) => variable.value);
    return Stream.map(evalOrderBy(input.input, env, position), (bindings) =>
      B.project(bindings, names),
    );
  }
  return evaluate(input, env);
};

const evalSlice = (op: Algebra.Slice, env: Env): S => {
  const position = op.offset + (op.limit ?? Infinity);
  const input = sliceInput(op, position < SNAPSHOT_CHUNK ? { ...env, short: true } : env);
  const dropped = op.offset > 0 ? Stream.drop(input, op.offset) : input;
  return op.limit !== undefined ? Stream.take(dropped, op.limit) : dropped;
};

/**
 * Evaluates an operator by its kind. Plain branches rather than `Match`:
 * `EXISTS` patterns and bind joins run it once per solution.
 */
const evaluateGeneric = (op: Algebra.Operation, env: Env): S => {
  if (Predicate.isTagged(op, 'Bgp')) {
    return evalBgp(
      op.patterns,
      env,
      Array.isReadonlyArrayEmpty(op.patterns) ? env.context : B.empty,
    );
  }
  if (Predicate.isTagged(op, 'Join')) return evalJoin(op, env);
  if (Predicate.isTagged(op, 'Filter')) {
    return filterStream(evaluate(op.input, env), op.expression, env);
  }
  if (Predicate.isTagged(op, 'Project')) {
    const names = op.variables.map((variable) => variable.value);
    return Stream.map(evaluate(op.input, env), (bindings) => B.project(bindings, names));
  }
  if (Predicate.isTagged(op, 'LeftJoin')) return evalLeftJoin(op, env);
  if (Predicate.isTagged(op, 'Union')) {
    return Stream.concat(evaluate(op.left, env), evaluate(op.right, env));
  }
  if (Predicate.isTagged(op, 'Extend')) return evalExtend(op, env);
  if (Predicate.isTagged(op, 'Path')) return evalPath(op, env, B.empty);
  if (Predicate.isTagged(op, 'Graph')) return evalGraph(op, env);
  if (Predicate.isTagged(op, 'Minus')) return evalMinus(op, env);
  if (Predicate.isTagged(op, 'Group')) return evalGroup(op, env);
  if (Predicate.isTagged(op, 'OrderBy')) return evalOrderBy(op, env);
  if (Predicate.isTagged(op, 'Distinct') || Predicate.isTagged(op, 'Reduced')) {
    return evalDistinct(op, env);
  }
  if (Predicate.isTagged(op, 'Slice')) return evalSlice(op, env);
  if (Predicate.isTagged(op, 'Values')) return Stream.fromIterable(op.bindings);
  return evalService(op, env);
};

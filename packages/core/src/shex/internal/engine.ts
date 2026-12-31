/**
 * The ShEx validation engine: a synchronous evaluator of `satisfies` with
 * memoisation and coinductive (greatest fixed point) handling of recursive
 * references, partition search for triple expressions over bags of triple
 * constraint assignments, and ShEx 2.2 `EXTENDS` / `ABSTRACT` /
 * `RESTRICTS` semantics.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Iterable from 'effect/Iterable';
import * as Match from 'effect/Match';
import * as HashMap from 'effect/HashMap';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Dataset from '../../Dataset.ts';
import * as Term from '../../Term.ts';
import type * as SemAct from '../SemAct.ts';
import type * as ShExJ from '../ShExJ.ts';
import { cardinality } from '../ShExJ.ts';
import type { SchemaIndex } from '../Structure.ts';
import { iterate } from './iterate.ts';
import { checkNodeConstraint } from './nodeConstraint.ts';
import * as Predicate from 'effect/Predicate';

/** An arc of a node's neighbourhood. */
export interface Arc {
  readonly triple: Term.Triple;
  readonly dir: 'out' | 'in';
  readonly predicate: string;
  /** The node at the other end of the arc. */
  readonly value: Term.Term;
}

interface Target {
  readonly label: string;
  count: number;
}

interface Ctx {
  /** The neighbourhood subset being matched (none: the full neighbourhood). */
  readonly arcs: Option.Option<ReadonlyArray<Arc>>;
  readonly target: Option.Option<Target>;
  readonly partitionClosed: boolean;
}

const FULL: Ctx = { arcs: Option.none(), target: Option.none(), partitionClosed: false };

/** None means success; a string is a failure reason. */
type Outcome = Option.Option<string>;

const success: Outcome = Option.none();

/** The labels of the unfinished (recursive) checks an outcome depends on. */
type Deps = MutableHashSet.MutableHashSet<string>;

/** Whether a triple expression was used, and the outcome of its semantic actions. */
interface Visit {
  readonly used: boolean;
  readonly r: Outcome;
}

const unused: Visit = { used: false, r: success };

/** A triple constraint of a shape and the bag position of its arcs. */
type LocalIndex = WeakMap<ShExJ.TripleConstraint, number>;

/** An arc with the triple constraints it can be assigned to. */
interface Choice {
  readonly arc: Arc;
  readonly tcs: ReadonlyArray<ShExJ.TripleConstraint>;
}

/** An arc assigned to one of its triple constraints. */
interface Assigned {
  readonly arc: Arc;
  readonly tc: ShExJ.TripleConstraint;
}

/** A failure reason as the messages print it (`undefined` when there is none). */
const show = (outcome: Outcome): string => Option.getOrElse(outcome, () => 'undefined');

const bagKey = (bag: ReadonlyArray<number>): string => bag.join(',');

const dedupe = (bags: ReadonlyArray<ReadonlyArray<number>>): Array<ReadonlyArray<number>> =>
  Array.fromIterable(
    MutableHashMap.values(
      MutableHashMap.fromIterable(Array.map(bags, (bag) => [bagKey(bag), bag])),
    ),
  );

/** The first of the alternatives of a `ShapeOr` that `n` satisfies, preferring the target. */
const satisfiesOr = (
  shapeOr: ShExJ.ShapeOr,
  engine: Engine,
  term: Term.Term,
  ctx: Ctx,
  deps: Deps,
): Outcome => {
  // When validating a descendant of a target shape, prefer an
  // alternative that goes through the target.
  let first: Outcome = Option.none();
  let passed = false;
  const throughTarget = Array.some(shapeOr.shapeExprs, (shapeExpr) => {
    const before = Option.match(ctx.target, { onNone: () => 0, onSome: (target) => target.count });
    const outcome = engine.satisfies(term, shapeExpr, ctx, deps, Option.none());
    if (Option.isNone(outcome)) {
      if (
        Option.match(ctx.target, { onNone: () => true, onSome: (target) => target.count > before })
      ) {
        return true;
      }
      passed = true;
    } else if (Option.isNone(first)) first = outcome;
    return false;
  });
  return throughTarget || passed
    ? success
    : Option.some(`${term.key} matches none of the alternatives (${show(first)})`);
};

// Built once: `satisfies` runs it for every shape expression of every node it checks.
const satisfiesExpr: (
  e: ShExJ.ShapeExpr,
  engine: Engine,
  n: Term.Term,
  ctx: Ctx,
  deps: Deps,
  declLabel: Option.Option<string>,
) => Outcome = Match.fn(
  (
    shapeExpr: ShExJ.ShapeExpr,
    _engine: Engine,
    _n: Term.Term,
    _ctx: Ctx,
    _deps: Deps,
    _declLabel: Option.Option<string>,
  ) => shapeExpr,
).pipe(
  Match.withReturnType<Outcome>(),
  Match.when({ type: 'ShapeAnd' }, (shapeAnd, _e, engine, term, ctx, deps) =>
    Array.findFirst(shapeAnd.shapeExprs, (shapeExpr) =>
      engine.satisfies(term, shapeExpr, ctx, deps, Option.none()),
    ),
  ),
  Match.when({ type: 'ShapeOr' }, (shapeOr, _e, engine, term, ctx, deps) =>
    satisfiesOr(shapeOr, engine, term, ctx, deps),
  ),
  Match.when({ type: 'ShapeNot' }, (shapeNot, _e, engine, term, ctx, deps) =>
    Option.isNone(engine.satisfies(term, shapeNot.shapeExpr, ctx, deps, Option.none()))
      ? Option.some(`${term.key} matches a negated shape expression`)
      : success,
  ),
  Match.when({ type: 'NodeConstraint' }, (nodeConstraint, _e, engine, term) => {
    const option = checkNodeConstraint(term, nodeConstraint);
    if (Option.isSome(option)) return option;
    return engine.runSemActs(nodeConstraint.semActs, {
      site: 'nodeConstraint',
      node: Option.some(term),
    });
  }),
  Match.when({ type: 'ShapeExternal' }, (_e, _input, engine, term, ctx, deps, declLabel) =>
    Option.match(
      Option.flatMap(declLabel, (line) => MutableHashMap.get(engine.externs, line)),
      {
        onNone: () =>
          Option.some(
            `no definition available for external shape ${Option.getOrElse(declLabel, () => 'undefined')}`,
          ),
        onSome: (ext) => engine.satisfies(term, ext.shapeExpr, ctx, deps, Option.none()),
      },
    ),
  ),
  Match.when({ type: 'Shape' }, (shape, _e, engine, term, ctx, deps) =>
    engine.matchesShape(term, shape, ctx, deps),
  ),
  Match.exhaustive,
);

/** Appends to `out` the triple constraints of `tcs` it does not have yet. */
const addAll = (
  out: Array<ShExJ.TripleConstraint>,
  tcs: ReadonlyArray<ShExJ.TripleConstraint>,
): void =>
  tcs.forEach((tc) => {
    if (!out.includes(tc)) out.push(tc);
  });

// Built once: `extensionTcs` runs it for every shape expression an extension refers to.
const extensionTcsOf: (
  e: ShExJ.ShapeExpr,
  engine: Engine,
  out: Array<ShExJ.TripleConstraint>,
  seen: MutableHashSet.MutableHashSet<string>,
) => void = Match.fn(
  (
    shapeExpr: ShExJ.ShapeExpr,
    _engine: Engine,
    _out: Array<ShExJ.TripleConstraint>,
    _seen: MutableHashSet.MutableHashSet<string>,
  ) => shapeExpr,
).pipe(
  Match.when({ type: 'Shape' }, (shape, _e, engine, out, seen) => {
    addAll(out, engine.localTcs(shape));
    shape.extends?.forEach((extend) => engine.extensionTcs(extend, out, seen));
  }),
  Match.when({ type: Match.is('ShapeAnd', 'ShapeOr') }, (entry, _e, engine, out, seen) => {
    entry.shapeExprs.forEach((shapeExpr) => engine.extensionTcs(shapeExpr, out, seen));
  }),
  Match.when({ type: 'ShapeNot' }, (shapeNot, _e, engine, out, seen) => {
    engine.extensionTcs(shapeNot.shapeExpr, out, seen);
  }),
  Match.orElse(() => undefined),
);

/** The arcs of `quads` in one direction, each triple once. */
const arcsOf = (
  quads: Iterable<Term.Quad>,
  dir: Arc['dir'],
  valueOf: (q: Term.Quad) => Term.Term,
): Array<Arc> => {
  const seen = MutableHashSet.empty<string>();
  return Array.filterMap(Array.fromIterable(quads), (quad) => {
    const triple = Term.triple(quad.subject, quad.predicate, quad.object);
    if (MutableHashSet.has(seen, triple.key)) return Result.failVoid;
    MutableHashSet.add(seen, triple.key);
    return Result.succeed({ triple, dir, predicate: quad.predicate.value, value: valueOf(quad) });
  });
};

export class Engine {
  private readonly cache = MutableHashMap.empty<string, Outcome>();
  private readonly inProgress = MutableHashSet.empty<string>();
  private readonly neighbourhoods = MutableHashMap.empty<string, ReadonlyArray<Arc>>();
  private readonly shapeTcs = new WeakMap<object, ReadonlyArray<ShExJ.TripleConstraint>>();

  readonly index: SchemaIndex;
  readonly dataset: Dataset.Dataset;
  readonly handler: SemAct.Handler;
  readonly externs: MutableHashMap.MutableHashMap<string, ShExJ.ShapeDecl>;
  constructor(
    index: SchemaIndex,
    dataset: Dataset.Dataset,
    handler: SemAct.Handler,
    externs: MutableHashMap.MutableHashMap<string, ShExJ.ShapeDecl>,
  ) {
    this.index = index;
    this.dataset = dataset;
    this.handler = handler;
    this.externs = externs;
  }

  // ---------------------------------------------------------------------------
  // Data access
  // ---------------------------------------------------------------------------

  neighbourhood(term: Term.Term): ReadonlyArray<Arc> {
    return Option.getOrElse(MutableHashMap.get(this.neighbourhoods, term.key), () => {
      const arcs = [
        ...(Term.isResource(term) || Term.isTriple(term)
          ? arcsOf(Dataset.match(this.dataset, { subject: term }), 'out', (quad) => quad.object)
          : []),
        ...(!Term.isVariable(term) && !Term.isDefaultGraph(term)
          ? arcsOf(Dataset.match(this.dataset, { object: term }), 'in', (quad) => quad.subject)
          : []),
      ];
      MutableHashMap.set(this.neighbourhoods, term.key, arcs);
      return arcs;
    });
  }

  // ---------------------------------------------------------------------------
  // Semantic actions
  // ---------------------------------------------------------------------------

  runSemActs(acts: ReadonlyArray<ShExJ.SemAct> = [], context: SemAct.SemActContext): Outcome {
    return Array.findFirst(acts, (act) => {
      const option = this.handler(act, context);
      return Option.isSome(option) && !option.value
        ? Option.some(`semantic action <${act.name}> failed`)
        : Option.none();
    });
  }

  // ---------------------------------------------------------------------------
  // Shape labels
  // ---------------------------------------------------------------------------

  /** Validates `term` against a shape label (or a descendant) on its full neighbourhood. */
  validateLabel(term: Term.Term, label: string, deps: Deps): Outcome {
    return this.memoized(`${term.key}\u0000${label}`, deps, (local) =>
      this.satisfiesDescendant(term, label, local),
    );
  }

  /** Validates `term` against the start shape expression. */
  validateStart(term: Term.Term, deps: Deps): Outcome {
    const start = this.index.schema.start;
    if (start === undefined) return Option.some('the schema has no start shape');
    return this.memoized(`${term.key}\u0000\u0000START`, deps, (local) =>
      this.satisfies(term, start, FULL, local, Option.none()),
    );
  }

  /**
   * Runs `check` once per `key` (a node and shape pair), caching its outcome.
   * A key already in progress is a recursive reference: it succeeds for now
   * and is reported to the caller in `deps`, and an outcome is cached only
   * once it no longer depends on an unfinished key.
   */
  private memoized(key: string, deps: Deps, check: (local: Deps) => Outcome): Outcome {
    const cached = MutableHashMap.get(this.cache, key);
    if (Option.isSome(cached)) return cached.value;
    if (MutableHashSet.has(this.inProgress, key)) {
      MutableHashSet.add(deps, key);
      return success;
    }
    MutableHashSet.add(this.inProgress, key);
    const local = MutableHashSet.empty<string>();
    const result = Result.try(() => check(local));
    MutableHashSet.remove(this.inProgress, key);
    if (Result.isFailure(result)) throw result.failure;
    const resultSuccess = result.success;
    MutableHashSet.remove(local, key);
    if (Option.isSome(resultSuccess) || MutableHashSet.size(local) === 0)
      MutableHashMap.set(this.cache, key, resultSuccess);
    Iterable.forEach(local, (digits) => MutableHashSet.add(deps, digits));
    return resultSuccess;
  }

  private satisfiesDescendant(term: Term.Term, label: string, deps: Deps): Outcome {
    const decl = HashMap.get(this.index.shapes, label);
    if (Option.isNone(decl)) return Option.some(`unknown shape ${label}`);
    const candidates = [
      label,
      ...Option.getOrElse(HashMap.get(this.index.descendants, label), () => []),
    ].filter(
      (line) =>
        !Option.exists(
          HashMap.get(this.index.shapes, line),
          (shapeDecl) => shapeDecl.abstract === true,
        ),
    );
    if (Array.isReadonlyArrayEmpty(candidates))
      return Option.some(`${label} is abstract and has no concrete extension`);
    let first: Outcome = Option.none();
    const found = Array.some(candidates, (candidate) => {
      const target: Option.Option<Target> =
        candidate === label ? Option.none() : Option.some({ label, count: 0 });
      const outcome = this.satisfiesDecl(
        term,
        candidate,
        { arcs: Option.none(), target, partitionClosed: false },
        deps,
      );
      if (
        Option.isNone(outcome) &&
        Option.match(target, { onNone: () => true, onSome: (value) => value.count > 0 })
      )
        return true;
      if (Option.isNone(first))
        first = Option.orElse(outcome, () =>
          Option.some(`${term.key} matches ${candidate} but not through ${label}`),
        );
      return false;
    });
    return found ? success : first;
  }

  private satisfiesDecl(term: Term.Term, label: string, ctx: Ctx, deps: Deps): Outcome {
    const found = HashMap.get(this.index.shapes, label);
    if (Option.isNone(found)) return Option.some(`unknown shape ${label}`);
    const decl = found.value;
    return Array.findFirst([...(decl.restricts ?? []), decl.shapeExpr], (shapeExprOrRef) =>
      this.satisfies(term, shapeExprOrRef, ctx, deps, Option.some(label)),
    );
  }

  // ---------------------------------------------------------------------------
  // Shape expressions
  // ---------------------------------------------------------------------------

  satisfies(
    term: Term.Term,
    shapeExprOrRef: ShExJ.ShapeExprOrRef,
    ctx: Ctx,
    deps: Deps,
    declLabel: Option.Option<string>,
  ): Outcome {
    if (Predicate.isString(shapeExprOrRef)) {
      if (Option.isNone(ctx.arcs)) return this.validateLabel(term, shapeExprOrRef, deps);
      const outcome = this.satisfiesDecl(term, shapeExprOrRef, ctx, deps);
      if (
        Option.isNone(outcome) &&
        Option.isSome(ctx.target) &&
        ctx.target.value.label === shapeExprOrRef
      )
        ctx.target.value.count++;
      return outcome;
    }
    return satisfiesExpr(shapeExprOrRef, this, term, ctx, deps, declLabel);
  }

  // ---------------------------------------------------------------------------
  // Triple constraints
  // ---------------------------------------------------------------------------

  /** The triple constraints of a triple expression (through inclusions). */
  private tcsOf(
    te: ShExJ.TripleExprOrRef,
    out: Array<ShExJ.TripleConstraint>,
    seen: MutableHashSet.MutableHashSet<string>,
  ): void {
    if (Predicate.isString(te)) {
      if (MutableHashSet.has(seen, te)) return;
      MutableHashSet.add(seen, te);
      const included = HashMap.get(this.index.tripleExprs, te);
      if (Option.isSome(included)) this.tcsOf(included.value, out, seen);
      return;
    }
    if (te.type === 'TripleConstraint') {
      if (!out.includes(te)) out.push(te);
    } else te.expressions.forEach((expression) => this.tcsOf(expression, out, seen));
  }

  localTcs(shape: ShExJ.Shape): ReadonlyArray<ShExJ.TripleConstraint> {
    const cached = this.shapeTcs.get(shape);
    if (cached !== undefined) return cached;
    const out: Array<ShExJ.TripleConstraint> = [];
    if (shape.expression !== undefined) this.tcsOf(shape.expression, out, MutableHashSet.empty());
    this.shapeTcs.set(shape, out);
    return out;
  }

  /** All triple constraints of the shapes an extension refers to (recursively). */
  extensionTcs(
    shapeExprOrRef: ShExJ.ShapeExprOrRef,
    out: Array<ShExJ.TripleConstraint>,
    seen: MutableHashSet.MutableHashSet<string>,
  ): void {
    if (Predicate.isString(shapeExprOrRef)) {
      if (MutableHashSet.has(seen, shapeExprOrRef)) return;
      MutableHashSet.add(seen, shapeExprOrRef);
      const decl = HashMap.get(this.index.shapes, shapeExprOrRef);
      if (Option.isSome(decl)) {
        decl.value.restricts?.forEach((restrict) => this.extensionTcs(restrict, out, seen));
        this.extensionTcs(decl.value.shapeExpr, out, seen);
      }
      return;
    }
    extensionTcsOf(shapeExprOrRef, this, out, seen);
  }

  matchesShape(term: Term.Term, shape: ShExJ.Shape, ctx: Ctx, deps: Deps): Outcome {
    const arcs = Option.getOrElse(ctx.arcs, () => this.neighbourhood(term));
    const closed = shape.closed === true || ctx.partitionClosed;
    const local = this.localTcs(shape);
    const extensions = shape.extends ?? [];
    const extTcs = Array.map(extensions, (extension) => {
      const out: Array<ShExJ.TripleConstraint> = [];
      this.extensionTcs(extension, out, MutableHashSet.empty());
      return out;
    });
    const all = Array.dedupeWith(
      [...local, ...Array.flatten(extTcs)],
      (left, right) => left === right,
    );
    const localIndex: LocalIndex = new WeakMap(
      Array.map(local, (tc, index) => [tc, index] as const),
    );
    const extGroupsOf = new WeakMap<ShExJ.TripleConstraint, Array<number>>();
    extTcs.forEach((group, index) =>
      group.forEach((tc) => {
        if (localIndex.has(tc)) return;
        const value = extGroupsOf.get(tc);
        if (value === undefined) extGroupsOf.set(tc, [index]);
        else value.push(index);
      }),
    );
    const byPredicate = Array.groupBy(
      all,
      (tc) => `${tc.inverse === true ? 'in' : 'out'} ${tc.predicate}`,
    );
    const extra = MutableHashSet.fromIterable(shape.extra ?? []);

    // Candidate triple constraints of every arc.
    const choices: Array<Choice> = [];
    const valueCache = MutableHashMap.empty<string, Outcome>();
    const valueOutcome = (
      tc: ShExJ.TripleConstraint,
      valueExpr: ShExJ.ShapeExprOrRef,
      arc: Arc,
    ) => {
      const ck = `${all.indexOf(tc)} ${arc.value.key}`;
      return Option.getOrElse(MutableHashMap.get(valueCache, ck), () => {
        const outcome = this.satisfies(arc.value, valueExpr, FULL, deps, Option.none());
        MutableHashMap.set(valueCache, ck, outcome);
        return outcome;
      });
    };
    const arcFailure = Array.findFirst(arcs, (arc): Outcome => {
      const tcs = byPredicate[`${arc.dir} ${arc.predicate}`];
      if (tcs === undefined) {
        return arc.dir === 'out' && closed
          ? Option.some(`closed shape does not allow ${arc.triple.key}`)
          : success;
      }
      let firstReason: Outcome = Option.none();
      const ok = Array.filter(tcs, (tc) => {
        if (tc.valueExpr === undefined) return true;
        const outcome = valueOutcome(tc, tc.valueExpr, arc);
        if (Option.isNone(outcome)) return true;
        if (Option.isNone(firstReason)) firstReason = outcome;
        return false;
      });
      if (Array.isReadonlyArrayEmpty(ok)) {
        return MutableHashSet.has(extra, arc.predicate)
          ? success
          : Option.some(
              `${arc.triple.key} does not match its triple constraint: ${show(firstReason)}`,
            );
      }
      choices.push({ arc, tcs: ok });
      return success;
    });
    if (Option.isSome(arcFailure)) return arcFailure;

    const hasTcSemActs = local.some((tc) => tc.semActs !== undefined);
    const tried = MutableHashSet.empty<string>();
    // Filled in order by `search`, so it is dense once every arc is assigned.
    const assignment: Array<Assigned> = [];
    let firstFailure: Outcome = Option.none();

    const tryAssignment = (): Outcome => {
      const counts = globalThis.Array.from({ length: local.length }, () => 0);
      const partitions: Array<Array<Arc>> = extensions.map(() => []);
      const keyParts = Array.filterMap(assignment, ({ arc, tc }) => {
        const li = localIndex.get(tc);
        if (li !== undefined) {
          counts[li] = (counts[li] ?? 0) + 1;
          return hasTcSemActs ? Result.succeed(`L${li}`) : Result.failVoid;
        }
        const groups = extGroupsOf.get(tc) ?? [];
        groups.forEach((group) => partitions[group]?.push(arc));
        return Result.succeed(`E${groups.join('.')}`);
      });
      const key = `${counts.join(',')}|${keyParts.join('-')}`;
      if (MutableHashSet.has(tried, key)) return Option.some('duplicate partition');
      MutableHashSet.add(tried, key);
      // Local triple expression.
      if (shape.expression !== undefined) {
        if (!this.matchBag(shape.expression, counts, localIndex)) {
          return Option.some(`the triples of ${term.key} do not match the triple expression`);
        }
      } else if (counts.some((count) => count > 0)) return Option.some('unexpected triples');
      // Extensions.
      const extFailure = Array.findFirst(extensions, (extension, index) =>
        this.satisfies(
          term,
          extension,
          {
            arcs: Option.some(partitions[index] ?? []),
            target: ctx.target,
            partitionClosed: closed,
          },
          deps,
          Option.none(),
        ),
      );
      if (Option.isSome(extFailure)) return extFailure;
      // Semantic actions.
      const matched = Array.map(assignment, ({ arc }) => arc.triple);
      const tcFailure = Array.findFirst(assignment, ({ arc, tc }) =>
        localIndex.has(tc)
          ? this.runSemActs(tc.semActs, {
              site: 'tripleConstraint',
              node: Option.some(term),
              triple: arc.triple,
            })
          : success,
      );
      if (Option.isSome(tcFailure)) return tcFailure;
      if (shape.expression !== undefined) {
        const outcome = this.groupSemActs(shape.expression, counts, localIndex, term, matched);
        if (Option.isSome(outcome)) return outcome;
      }
      return this.runSemActs(shape.semActs, {
        site: 'shape',
        node: Option.some(term),
        triples: matched,
      });
    };

    const search = (index: number): boolean => {
      const choice = choices[index];
      if (choice === undefined) {
        const outcome = tryAssignment();
        if (Option.isNone(outcome)) return true;
        if (outcome.value !== 'duplicate partition' && Option.isNone(firstFailure))
          firstFailure = outcome;
        return false;
      }
      return Array.some(choice.tcs, (tc) => {
        assignment[index] = { arc: choice.arc, tc };
        return search(index + 1);
      });
    };
    if (search(0)) return success;
    return Option.orElse(firstFailure, () => Option.some(`${term.key} does not match the shape`));
  }

  // ---------------------------------------------------------------------------
  // Triple expression matching on bags
  // ---------------------------------------------------------------------------

  /** Whether the bag of triple constraint counts matches the triple expression. */
  private matchBag(
    te: ShExJ.TripleExprOrRef,
    counts: ReadonlyArray<number>,
    localIndex: LocalIndex,
  ): boolean {
    const zero = bagKey(counts.map(() => 0));
    return this.step(te, counts, localIndex, 0).some((bound) => bagKey(bound) === zero);
  }

  private resolveTe(te: ShExJ.TripleExprOrRef): Option.Option<ShExJ.TripleExpr> {
    return Predicate.isString(te) ? HashMap.get(this.index.tripleExprs, te) : Option.some(te);
  }

  /** All bags remaining after `te` (with its cardinality) consumes part of `bag`. */
  private step(
    te0: ShExJ.TripleExprOrRef,
    bag: ReadonlyArray<number>,
    localIndex: LocalIndex,
    depth: number,
  ): Array<ReadonlyArray<number>> {
    const resolved = this.resolveTe(te0);
    if (Option.isNone(resolved) || depth > 64) return [];
    const te = resolved.value;
    const { min, max } = cardinality(te);
    if (te.type === 'TripleConstraint') {
      const position = localIndex.get(te);
      if (position === undefined) return min === 0 ? [bag] : [];
      const avail = bag[position] ?? 0;
      const hi = Math.min(max, avail);
      return hi < min
        ? []
        : Array.map(Array.range(min, hi), (code) => {
            const nb = bag.slice();
            nb[position] = avail - code;
            return nb;
          });
    }
    const once = (bound: ReadonlyArray<number>): Array<ReadonlyArray<number>> =>
      te.type === 'OneOf'
        ? dedupe(
            te.expressions.flatMap((expression) =>
              this.step(expression, bound, localIndex, depth + 1),
            ),
          )
        : Array.reduce(te.expressions, [bound], (sets: Array<ReadonlyArray<number>>, expression) =>
            Array.isReadonlyArrayEmpty(sets)
              ? sets
              : dedupe(sets.flatMap((set) => this.step(expression, set, localIndex, depth + 1))),
          );
    const result = MutableHashMap.empty<string, ReadonlyArray<number>>();
    if (min === 0) MutableHashMap.set(result, bagKey(bag), bag);
    iterate({ i: 1, frontier: [bag] }, ({ i: index, frontier }) => {
      if (index > max || Array.isReadonlyArrayEmpty(frontier)) return Option.none();
      const next = dedupe(frontier.flatMap(once));
      if (index < min) return Option.some({ i: index + 1, frontier: next });
      const fresh = Array.filter(next, (bound) => {
        const bagKeyText = bagKey(bound);
        if (MutableHashMap.has(result, bagKeyText)) return false;
        MutableHashMap.set(result, bagKeyText, bound);
        return true;
      });
      return Option.some({ i: index + 1, frontier: fresh });
    });
    return Array.fromIterable(MutableHashMap.values(result));
  }

  /** Runs the semantic actions of the groups (EachOf/OneOf) that took part in a match. */
  private groupSemActs(
    te0: ShExJ.TripleExprOrRef,
    counts: ReadonlyArray<number>,
    localIndex: LocalIndex,
    term: Term.Term,
    triples: ReadonlyArray<Term.Triple>,
  ): Outcome {
    const visit = (
      node: ShExJ.TripleExprOrRef,
      seen: MutableHashSet.MutableHashSet<string>,
    ): Visit => {
      if (Predicate.isString(node)) {
        if (MutableHashSet.has(seen, node)) return unused;
        MutableHashSet.add(seen, node);
      }
      const resolved = this.resolveTe(node);
      if (Option.isNone(resolved)) return unused;
      const te = resolved.value;
      if (te.type === 'TripleConstraint') {
        const position = localIndex.get(te);
        return { used: position !== undefined && (counts[position] ?? 0) > 0, r: success };
      }
      let used = false;
      const failed = Array.findFirst(te.expressions, (expression) => {
        const visitResult = visit(expression, seen);
        if (Option.isSome(visitResult.r)) return Option.some(visitResult);
        used ||= visitResult.used;
        return Option.none();
      });
      if (Option.isSome(failed)) return failed.value;
      if (used || cardinality(te).min > 0) {
        const semActs = this.runSemActs(te.semActs, {
          site: 'tripleExpression',
          node: Option.some(term),
          triples,
        });
        if (Option.isSome(semActs)) return { used, r: semActs };
      }
      return { used, r: success };
    };
    return visit(te0, MutableHashSet.empty()).r;
  }
}

/**
 * Triple patterns as quad patterns, and solutions from the quads they match.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Dataset from '../../Dataset.ts';
import * as Term from '../../Term.ts';
import type * as Ast from '../Ast.ts';
import { Bindings } from '../Bindings.ts';
import type * as Store from '../Store.ts';
import * as StringMap from './stringMap.ts';

type PatternTerm = Ast.TermPattern | Term.Term;

/**
 * Substitutes bound variables: the ground term, or `None` while a variable
 * is unbound. Plain branches rather than `Match`: it runs for every term of
 * every triple pattern per solution.
 *
 * @internal
 */
export const ground = (
  patternTerm: PatternTerm,
  bindings: Bindings,
): Option.Option<Term.GroundTerm> => {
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
 *
 * @internal
 */
export const unify = (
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

/**
 * @internal
 */
export interface GroundPattern {
  readonly pattern: Ast.TriplePattern;
  readonly quad: Omit<Store.QuadPattern, 'graph'>;
  readonly unifyS: boolean;
  readonly unifyP: boolean;
  readonly unifyO: boolean;
}

/**
 * @internal
 */
export const groundPattern = (pattern: Ast.TriplePattern, bindings: Bindings): GroundPattern => {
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

/**
 * Extends `bindings` with a matching quad's terms, or fails where a variable
 * repeats with another value.
 *
 * @internal
 */
export const bindQuad = (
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
    return Result.succeed(new Bindings(map));
  }
  return Result.fail(undefined);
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
 *
 * @internal
 */
export const joinSnapshot = (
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

/**
 * The dataset pattern of a quad pattern; `None` if no quad can match it (a literal subject, …).
 *
 * @internal
 */
export const toDatasetPattern = (pattern: Store.QuadPattern): Option.Option<Dataset.Pattern> => {
  const { subject, predicate, object, graph } = pattern;
  if (predicate !== undefined && !Term.isNamedNode(predicate)) return Option.none();
  if (subject !== undefined && Term.isLiteral(subject)) return Option.none();
  if (graph !== undefined && !Term.isGraph(graph)) return Option.none();
  const out: { -readonly [K in keyof Dataset.Pattern]: Dataset.Pattern[K] } = {};
  if (subject !== undefined) out.subject = subject;
  if (predicate !== undefined) out.predicate = predicate;
  if (object !== undefined) out.object = object;
  if (graph !== undefined) out.graph = graph;
  return Option.some(out);
};

/**
 * Matches quad patterns against a dataset, as `QuadStoreShape.snapshotMatcher` does.
 *
 * @internal
 */
export const matcherOf =
  (dataset: Dataset.Dataset) =>
  (pattern: Store.QuadPattern): Iterable<Term.Quad> =>
    Option.match(toDatasetPattern(pattern), {
      onNone: () => [],
      onSome: (known) => Dataset.matchLazy(dataset, known),
    });

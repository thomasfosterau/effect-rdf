/**
 * Triple patterns as quad patterns, and solutions from the quads they match.
 *
 * @internal
 */
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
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

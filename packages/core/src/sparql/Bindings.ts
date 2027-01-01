/**
 * Solution mappings: immutable maps from variable names to RDF terms.
 *
 * `Bindings` implement `Equal` and `Hash` (two solutions are equal when they
 * bind the same variables to the same terms) and `Iterable` over
 * `[name, term]` pairs.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Equal from 'effect/Equal';
import * as Hash from 'effect/Hash';
import { NodeInspectSymbol } from 'effect/Inspectable';
import * as Iterable from 'effect/Iterable';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import { pipeArguments, type Pipeable } from 'effect/Pipeable';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import type * as Term from '../Term.ts';
import { Row } from './internal/row.ts';
import * as StringMap from './internal/stringMap.ts';

/** Orders `[name, term]` entries by name. */
const byName = Order.mapInput(Order.String, ([name]: readonly [string, Term.GroundTerm]) => name);

/**
 * @since 0.1.0
 * @category symbols
 */
export const TypeId: unique symbol = Symbol.for('@thomasfosterau/effect-rdf/sparql/Bindings');

/**
 * @since 0.1.0
 * @category symbols
 */
export type TypeId = typeof TypeId;

/**
 * A solution mapping.
 *
 * @since 0.1.0
 * @category models
 */
export class Bindings
  implements Iterable<readonly [string, Term.GroundTerm]>, Equal.Equal, Pipeable
{
  readonly [TypeId]: TypeId = TypeId;
  #key = Option.none<string>();
  /** @internal */
  readonly map: ReadonlyMap<string, Term.GroundTerm>;
  /**
   * The solution this one was extended from (by `BIND` / select
   * expressions), identifying the "same solution" for `BNODE(str)`.
   *
   * @internal
   */
  readonly origin: Bindings | undefined;
  constructor(map: ReadonlyMap<string, Term.GroundTerm>, origin?: Bindings) {
    this.map = map;
    this.origin = origin;
  }

  /** The number of bound variables. */
  get size(): number {
    return this.map.size;
  }

  /** A canonical string identifying this solution (used for hashing and DISTINCT). */
  get key(): string {
    if (Option.isSome(this.#key)) return this.#key.value;
    if (this.map.size === 1) {
      // Nothing to sort, and not remembered: as quick to make again
      const [only] = this.map;
      if (only !== undefined) return `${only[0]}=${only[1].key}`;
    }
    const key = Array.sort(this.map, byName)
      .map(([name, groundTerm]) => `${name}=${groundTerm.key}`)
      .join('\u0000');
    this.#key = Option.some(key);
    return key;
  }

  [Symbol.iterator](): Iterator<readonly [string, Term.GroundTerm]> {
    return this.map.entries();
  }

  [Equal.symbol](that: Equal.Equal): boolean {
    return isEqualBindings(that) && that.key === this.key;
  }

  [Hash.symbol](): number {
    return Hash.string(this.key);
  }

  pipe() {
    return pipeArguments(this, arguments);
  }

  toJSON(): Readonly<Record<string, string>> {
    return Record.fromEntries(
      globalThis.Array.from(this.map, ([key, value]) => [key, value.toString()]),
    );
  }

  toString(): string {
    return `{ ${globalThis.Array.from(this.map, ([key, value]) => `?${key} → ${value.toString()}`).join(', ')} }`;
  }

  [NodeInspectSymbol](): Readonly<Record<string, string>> {
    return this.toJSON();
  }
}

/**
 * @since 0.1.0
 * @category guards
 */
export const isBindings = (input: unknown): input is Bindings =>
  Predicate.hasProperty(input, TypeId);

const isEqualBindings = (that: Equal.Equal): that is Bindings =>
  Predicate.hasProperty(that, TypeId);

/**
 * The empty solution mapping (the join identity).
 *
 * @since 0.1.0
 * @category constructors
 */
export const empty: Bindings = new Bindings(new Row([], []));

/**
 * @since 0.1.0
 * @category constructors
 */
export const fromEntries = (
  entries: Iterable<readonly [string, Term.GroundTerm | undefined]>,
): Bindings => {
  const map = StringMap.empty<Term.GroundTerm>();
  Iterable.forEach(entries, ([key, value]) => {
    if (value !== undefined) map.set(key, value);
  });
  return new Bindings(map);
};

/**
 * Creates bindings from a record of variable names (without `?`) to terms.
 * `undefined` values are left unbound.
 *
 * @since 0.1.0
 * @category constructors
 */
export const make = (record: Readonly<Record<string, Term.GroundTerm | undefined>>): Bindings =>
  fromEntries(Record.toEntries(record));

/**
 * The term bound to a variable, if any.
 *
 * @since 0.1.0
 * @category getters
 */
export const get = (self: Bindings, name: string): Option.Option<Term.GroundTerm> =>
  Option.fromNullishOr(self.map.get(name));

/**
 * The term bound to a variable, or `undefined`.
 *
 * @since 0.1.0
 * @category getters
 */
export const getUndefined = (self: Bindings, name: string): Term.GroundTerm | undefined =>
  self.map.get(name);

/**
 * @since 0.1.0
 * @category getters
 */
export const has = (self: Bindings, name: string): boolean => self.map.has(name);

/**
 * The names of the bound variables.
 *
 * @since 0.1.0
 * @category getters
 */
export const variables = (self: Bindings): ReadonlyArray<string> =>
  globalThis.Array.from(self.map.keys());

/**
 * Binds a variable (replacing any existing binding).
 *
 * @since 0.1.0
 * @category combinators
 */
export const set = (self: Bindings, name: string, term: Term.GroundTerm): Bindings => {
  const map = StringMap.copy(self.map);
  map.set(name, term);
  return new Bindings(map, self.origin ?? self);
};

/**
 * Removes a binding.
 *
 * @since 0.1.0
 * @category combinators
 */
export const remove = (self: Bindings, name: string): Bindings => {
  if (!self.map.has(name)) return self;
  const map = StringMap.copy(self.map);
  map.delete(name);
  return new Bindings(map);
};

/**
 * Whether two solutions are compatible: every shared variable is bound to
 * the same term.
 *
 * @since 0.1.0
 * @category predicates
 */
export const compatible = (left: Bindings, right: Bindings): boolean => {
  const [small, large] = left.map.size <= right.map.size ? [left, right] : [right, left];
  return !Iterable.some(small.map, ([key, value]) => {
    const groundTerm = large.map.get(key);
    return groundTerm !== undefined && groundTerm.key !== value.key;
  });
};

/**
 * Whether two solutions share at least one variable.
 *
 * @since 0.1.0
 * @category predicates
 */
export const sharesVariable = (left: Bindings, right: Bindings): boolean => {
  const [small, large] = left.map.size <= right.map.size ? [left, right] : [right, left];
  return Iterable.some(small.map.keys(), (key) => large.map.has(key));
};

/**
 * Merges two solutions, returning `undefined` if they are not compatible.
 *
 * @since 0.1.0
 * @category combinators
 */
export const merge = (left: Bindings, right: Bindings): Bindings | undefined => {
  if (right.map.size === 0) return left;
  if (left.map.size === 0) return right;
  const map = StringMap.copy(left.map);
  // The first variable bound to different terms, if any (the others are merged in on the way).
  const clash = Iterable.some(right.map, ([key, value]) => {
    const groundTerm = map.get(key);
    if (groundTerm !== undefined) return groundTerm.key !== value.key;
    map.set(key, value);
    return false;
  });
  return clash ? undefined : new Bindings(map);
};

/**
 * Restricts a solution to the given variables.
 *
 * @since 0.1.0
 * @category combinators
 */
export const project = (self: Bindings, names: ReadonlyArray<string>): Bindings => {
  const map = StringMap.empty<Term.GroundTerm>();
  names.forEach((name) => {
    const groundTerm = self.map.get(name);
    if (groundTerm !== undefined) map.set(name, groundTerm);
  });
  return map.size === self.map.size ? self : new Bindings(map);
};

/**
 * Converts a solution to a plain record.
 *
 * @since 0.1.0
 * @category conversions
 */
export const toRecord = (self: Bindings): Readonly<Record<string, Term.GroundTerm>> =>
  Record.fromEntries(self.map);

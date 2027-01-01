/**
 * The facts known so far: a relation for each predicate and number of
 * arguments, and one of triples for frames.
 *
 * @internal
 */
import type { Value } from './values.ts';

/** @internal */
export type Tuple = ReadonlyArray<Value>;

/** The positions of the facts that have certain values in certain places. */
interface Index {
  /** How many facts are in it. */
  size: number;
  readonly positions: Map<string, Array<number>>;
}

const NONE: ReadonlyArray<number> = [];

/**
 * Facts in the order they were found. They are only ever added, so a range of
 * positions picks out what was known at some time.
 *
 * @internal
 */
export class Relation {
  readonly tuples: Array<Tuple> = [];
  readonly #positions = new Map<string, number>();
  readonly #indexes = new Map<string, Index>();
  /** The facts before `old` were known before the last round, those before `known` at its end. */
  old = 0;
  known = 0;

  /** Where a fact is, and whether it is a new one. */
  add(tuple: Tuple) {
    const key = keyOf(tuple);
    const position = this.#positions.get(key);
    if (position !== undefined) return { position, isNew: false };
    this.#positions.set(key, this.tuples.length);
    this.tuples.push(tuple);
    return { position: this.tuples.length - 1, isNew: true };
  }

  /** The positions, in order, of the facts with `values` at `places`. */
  find(places: ReadonlyArray<number>, values: Tuple): ReadonlyArray<number> {
    const name = places.join();
    const index = this.#indexes.get(name) ?? { size: 0, positions: new Map() };
    this.#indexes.set(name, index);
    for (; index.size < this.tuples.length; index.size++) {
      const tuple = this.tuples[index.size];
      if (tuple === undefined) break;
      const key = keyOf(places.flatMap((place) => tuple[place] ?? []));
      const same = index.positions.get(key);
      if (same === undefined) index.positions.set(key, [index.size]);
      else same.push(index.size);
    }
    return index.positions.get(keyOf(values)) ?? NONE;
  }
}

const keyOf = (values: Tuple): string => {
  let key = '';
  for (const value of values) key += `${value.id} `;
  return key;
};

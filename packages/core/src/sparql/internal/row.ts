import type * as Term from '../../Term.ts';

/**
 * The terms of a solution beside the names of its variables. The solutions of one pattern share
 * the names, so a solution is an array of terms rather than a `Map`, which costs several times
 * the time and space to make.
 *
 * @internal
 */
export class Row implements ReadonlyMap<string, Term.GroundTerm> {
  readonly names: ReadonlyArray<string>;
  readonly terms: ReadonlyArray<Term.GroundTerm>;

  /** `names` are distinct, one for each term. */
  constructor(names: ReadonlyArray<string>, terms: ReadonlyArray<Term.GroundTerm>) {
    this.names = names;
    this.terms = terms;
  }

  get size(): number {
    return this.terms.length;
  }

  get(name: string): Term.GroundTerm | undefined {
    const index = this.names.indexOf(name);
    return index < 0 ? undefined : this.terms[index];
  }

  has(name: string): boolean {
    return this.names.includes(name);
  }

  forEach(
    visit: (term: Term.GroundTerm, name: string, row: ReadonlyMap<string, Term.GroundTerm>) => void,
  ): void {
    this.terms.forEach((term, index) => {
      const name = this.names[index];
      if (name !== undefined) visit(term, name, this);
    });
  }

  *entries(): MapIterator<[string, Term.GroundTerm]> {
    for (const [index, term] of this.terms.entries()) {
      const name = this.names[index];
      if (name !== undefined) yield [name, term];
    }
  }

  keys(): MapIterator<string> {
    return this.names.values();
  }

  values(): MapIterator<Term.GroundTerm> {
    return this.terms.values();
  }

  [Symbol.iterator](): MapIterator<[string, Term.GroundTerm]> {
    return this.entries();
  }
}

/**
 * No names. What is remembered for an array of names starts with this one, which no row has.
 *
 * @internal
 */
export const NO_NAMES: ReadonlyArray<string> = [];

/**
 * The names a solution binds: of a `Row`, the same array for every solution of its pattern, so
 * that what was worked out for one solution is known to hold for the next.
 *
 * @internal
 */
export const namesOf = (map: ReadonlyMap<string, Term.GroundTerm>): ReadonlyArray<string> =>
  map instanceof Row ? map.names : Array.from(map.keys());

/**
 * The terms of a solution, in the order of its names.
 *
 * @internal
 */
export const termsOf = (
  map: ReadonlyMap<string, Term.GroundTerm>,
): ReadonlyArray<Term.GroundTerm> => (map instanceof Row ? map.terms : Array.from(map.values()));

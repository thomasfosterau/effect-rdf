/**
 * The plumbing shared by values compared by a canonical string key: RDF terms
 * and N3 collections, statements and formulas.
 *
 * @internal
 */
import * as Equal from 'effect/Equal';
import * as Hash from 'effect/Hash';
import { NodeInspectSymbol } from 'effect/Inspectable';
import { pipeArguments, type Pipeable } from 'effect/Pipeable';

/**
 * A value whose equality is its `key`, computed and hashed on first use.
 *
 * @internal
 */
export abstract class KeyedValue implements Equal.Equal, Pipeable {
  abstract readonly _tag: string;
  // `''` stands for "not yet": no key but the default graph's is empty, and computing that
  // again is free. The hash has its own flag, since any number, 0 included, is a hash.
  #key = '';
  #hash = 0;
  #hashed = false;

  /** The canonical serialisation of this value, which equality and hashing follow. */
  get key(): string {
    if (this.#key === '') this.#key = this.computeKey();
    return this.#key;
  }

  protected abstract computeKey(): string;

  /** Whether `that` is a value of the same family, so that equal keys mean equal values. */
  protected abstract sameFamily(that: unknown): that is KeyedValue;

  /**
   * The hash, consistent with `key` (equal keys give equal hashes). Subclasses
   * override it to combine their parts' hashes without building a key.
   */
  protected computeHash(): number {
    return Hash.string(this.key);
  }

  /** `_tag` under RDF/JS's name. The terms are not RDF/JS terms: convert with `RdfJs`. */
  get termType(): this['_tag'] {
    return this._tag;
  }

  /** Whether `that` has the same key (only values of the same family compare equal). */
  equals(that: unknown): boolean {
    return this.sameFamily(that) && that.key === this.key;
  }

  [Equal.symbol](that: Equal.Equal): boolean {
    return this.equals(that);
  }

  [Hash.symbol](): number {
    if (!this.#hashed) {
      this.#hash = this.computeHash();
      this.#hashed = true;
    }
    return this.#hash;
  }

  pipe() {
    return pipeArguments(this, arguments);
  }

  toString(): string {
    return this.key;
  }

  toJSON() {
    return { _tag: this._tag, value: this.key };
  }

  [NodeInspectSymbol](): string {
    return `${this._tag}(${this.key})`;
  }
}

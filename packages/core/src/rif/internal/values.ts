/**
 * The values rules are about: RDF terms, compared by what they denote, and
 * lists. Each value exists once, so two are equal when they are one object.
 *
 * @internal
 */
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Datatypes from '../../internal/datatypes.ts';
import * as Term from '../../Term.ts';
import { rdf } from '../../Vocab.ts';
import { lazy } from './lazy.ts';
import { canonicalXml } from './xmlLiteral.ts';
import { XML_LITERAL } from './vocabulary.ts';

/**
 * Thrown when a value would be too large to go on with.
 *
 * @internal
 */
export class LimitExceeded {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

/** @internal */
export interface TermValue {
  readonly _tag: 'Term';
  readonly id: number;
  /** The first spelling met. */
  readonly term: Term.GroundTerm;
  /** A literal's value, if its datatype is known and it is well-typed. */
  readonly literal: Option.Option<Datatypes.Value>;
}

/**
 * A non-empty list. Lists share their tails, so putting an item in front of
 * one costs no more than for a short list.
 *
 * @internal
 */
export interface ListValue {
  readonly _tag: 'List';
  readonly id: number;
  readonly first: Value;
  readonly rest: Value;
  readonly length: number;
  /** How deep lists are nested in it. */
  readonly depth: number;
}

/** Deeper nesting would overflow the stack of whatever goes through it. */
const MAX_DEPTH = 1000;

/** @internal */
export type Value = TermValue | ListValue;

const supported = lazy(() => new Set(Datatypes.supported.map(({ value }) => value)));

/** @internal */
export const literalValue = (literal: Term.Literal): Option.Option<Datatypes.Value> => {
  const datatype = literal.datatype.value;
  if (datatype === XML_LITERAL)
    return Option.map(canonicalXml(literal.value), (text) => ({ space: XML_LITERAL, text }));
  return supported().has(datatype) ? Datatypes.valueOf(literal) : Option.none();
};

/** @internal */
export class Values {
  readonly #terms = new Map<string, Value>();
  readonly #values = new Map<string, Value>();
  /** What a list is called in RDF, by the list's id. */
  readonly #nodes = new Map<number, Term.Resource>();
  #count = 0;
  /** The empty list, which is `rdf:nil`. */
  readonly nil: Value = this.of(rdf.nil);

  of(term: Term.GroundTerm): Value {
    const known = this.#terms.get(term.key);
    if (known !== undefined) return known;
    const literal = Term.isLiteral(term) ? literalValue(term) : Option.none();
    const value = Option.match(literal, {
      onNone: () => this.#make(term, literal),
      onSome: ({ space, text }) => {
        const key = `${space} ${text}`;
        const same = this.#values.get(key);
        if (same !== undefined) return same;
        const made = this.#make(term, literal);
        this.#values.set(key, made);
        return made;
      },
    });
    this.#terms.set(term.key, value);
    return value;
  }

  #make(term: Term.GroundTerm, literal: Option.Option<Datatypes.Value>): Value {
    return { _tag: 'Term', id: this.#count++, term, literal };
  }

  cons(first: Value, rest: Value): Value {
    const key = `${first.id},${rest.id}`;
    const known = this.#values.get(key);
    if (known !== undefined) return known;
    const depth = Math.max(
      Predicate.isTagged(first, 'List') ? first.depth + 1 : 1,
      Predicate.isTagged(rest, 'List') ? rest.depth : 1,
    );
    if (depth > MAX_DEPTH) throw new LimitExceeded(`Lists are nested more than ${MAX_DEPTH} deep`);
    const list: Value = {
      _tag: 'List',
      id: this.#count++,
      first,
      rest,
      length: 1 + (Predicate.isTagged(rest, 'List') ? rest.length : 0),
      depth,
    };
    this.#values.set(key, list);
    return list;
  }

  list(items: ReadonlyArray<Value>): Value {
    return items.reduceRight((rest, first) => this.cons(first, rest), this.nil);
  }

  /** The items of a list, and none for a value that isn't one. */
  items(value: Value): Option.Option<ReadonlyArray<Value>> {
    const items: Array<Value> = [];
    let rest = value;
    while (Predicate.isTagged(rest, 'List')) {
      items.push(rest.first);
      rest = rest.rest;
    }
    return rest === this.nil ? Option.some(items) : Option.none();
  }

  /** A blank node that no term met so far is. */
  fresh(): Term.BlankNode {
    for (;;) {
      const node = Term.blankNode();
      if (!this.#terms.has(node.key)) return node;
    }
  }

  isKnown(term: Term.Term): boolean {
    return this.#terms.has(term.key);
  }

  /** Lets a node of an RDF graph stand for a list; the first one for it is kept. */
  name(list: Value, node: Term.Resource): void {
    if (!this.#nodes.has(list.id)) this.#nodes.set(list.id, node);
  }

  /** The RDF term for a value: for a list, the node of one. */
  term(value: Value): Term.GroundTerm {
    if (Predicate.isTagged(value, 'Term')) return value.term;
    const known = this.#nodes.get(value.id);
    if (known !== undefined) return known;
    const node = this.fresh();
    this.of(node);
    this.#nodes.set(value.id, node);
    return node;
  }
}

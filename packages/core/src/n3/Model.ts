/**
 * The Notation3 data model.
 *
 * N3 extends RDF with quoted graphs (formulas), first-class lists
 * (collections), universally quantified variables and literals or other
 * non-IRI terms in any position of a statement. Core RDF `Quad`s only allow
 * ground terms, so this module defines an N3-specific model on top of the
 * core term classes:
 *
 * - `N3Term` = core `NamedNode` | `BlankNode` | `Literal` | `Variable`, plus
 *   the N3-only `Collection` (an N3 list) and `Formula` (a graph term).
 * - `Statement` — a triple of arbitrary `N3Term`s.
 * - `Formula` — an unordered set of statements. Formulas are values: two
 *   formulas with the same statements are equal (`Equal.equals`), which
 *   matches the N3 semantics of graph terms.
 * - `Document` — a parsed N3 document: its top-level formula together with
 *   the prefixes and base IRI it declared.
 *
 * Quick variables (`?x`) are represented by core `Term.Variable`s. Blank
 * nodes keep their core representation; a blank node is implicitly
 * existentially quantified in the innermost formula that contains all of its
 * occurrences.
 *
 * Like core terms, `Collection`, `Formula` and `Statement` implement `Equal`
 * and `Hash` through a canonical `key`.
 *
 * @since 0.1.0
 */
import * as Option from 'effect/Option';
import * as Array from 'effect/Array';
import * as Hash from 'effect/Hash';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { KeyedValue } from '../internal/keyed.ts';
import * as PrefixMap from '../PrefixMap.ts';
import * as Term from '../Term.ts';
import * as Guards from './internal/guards.ts';

/**
 * @since 0.1.0
 * @category symbols
 */
export const TypeId: unique symbol = Symbol.for('@thomasfosterau/effect-rdf/n3/Model');

/**
 * @since 0.1.0
 * @category symbols
 */
export type TypeId = typeof TypeId;

abstract class N3Base extends KeyedValue {
  readonly [TypeId]: TypeId = TypeId;

  protected sameFamily(that: unknown): that is N3Base {
    return isN3Base(that);
  }
}

/** Whether a value is an N3 collection, statement or formula (it carries the `TypeId`). */
const isN3Base = (input: unknown): input is N3Base => Predicate.hasProperty(input, TypeId);

/**
 * An N3 list (collection): an ordered, first-class sequence of terms,
 * written `( a b c )`. The empty collection corresponds to `rdf:nil`.
 *
 * @since 0.1.0
 * @category models
 */
export class Collection extends N3Base {
  readonly _tag = 'Collection' as const;
  readonly items: ReadonlyArray<N3Term>;
  constructor(items: ReadonlyArray<N3Term>) {
    super();
    this.items = items;
  }
  protected override computeHash(): number {
    return this.items.reduce((h, item) => Hash.combine(h, item[Hash.symbol]()), Hash.string('()'));
  }
  protected computeKey(): string {
    return Array.isReadonlyArrayEmpty(this.items)
      ? '()'
      : `( ${this.items.map((item) => item.key).join(' ')} )`;
  }
}

/**
 * An N3 statement: a triple whose subject, predicate and object may be any
 * `N3Term`.
 *
 * @since 0.1.0
 * @category models
 */
export class Statement<
  out S extends N3Term = N3Term,
  out P extends N3Term = N3Term,
  out O extends N3Term = N3Term,
> extends N3Base {
  readonly _tag = 'Statement' as const;
  readonly subject: S;
  readonly predicate: P;
  readonly object: O;
  constructor(subject: S, predicate: P, object: O) {
    super();
    this.subject = subject;
    this.predicate = predicate;
    this.object = object;
  }
  protected override computeHash(): number {
    return Hash.combine(
      Hash.combine(this.subject[Hash.symbol](), this.predicate[Hash.symbol]()),
      this.object[Hash.symbol](),
    );
  }
  protected computeKey(): string {
    return `${this.subject.key} ${this.predicate.key} ${this.object.key}`;
  }
}

/**
 * Whether two terms are equal (have the same key), compared by their parts
 * where that avoids building keys: identical or differently hashed terms are
 * decided at once, and statements, collections and formulas are compared
 * part by part. Only leaf terms (IRIs, literals, blank nodes, variables) are
 * compared by key.
 */
const sameTerm = (left: N3Term, right: N3Term): boolean => {
  if (left === right) return true;
  if (left[Hash.symbol]() !== right[Hash.symbol]()) return false;
  if (left instanceof Formula) return right instanceof Formula && sameFormula(left, right);
  if (left instanceof Collection) {
    return (
      right instanceof Collection &&
      left.items.length === right.items.length &&
      left.items.every((item, index) => sameTerm(item, right.items[index] ?? item))
    );
  }
  if (right instanceof Formula || right instanceof Collection) return false;
  return left.key === right.key;
};

/** Whether two statements are equal: their terms are (`sameTerm`). */
const sameStatement = (left: Statement, right: Statement): boolean =>
  sameTerm(left.subject, right.subject) &&
  sameTerm(left.predicate, right.predicate) &&
  sameTerm(left.object, right.object);

/** Whether two formulas have the same statements (searched for small ones, by key otherwise). */
const sameFormula = (left: Formula, right: Formula): boolean => {
  const as = left.statements;
  const bs = right.statements;
  if (as.length !== bs.length) return false;
  if (as.length > 8) return left.key === right.key;
  return as.every((state) => bs.some((target) => sameStatement(state, target)));
};

/**
 * The statements without duplicates, keeping the first of each: by their
 * structural hashes, comparing keys only when two hashes are equal, so that
 * no key is built for statements that differ.
 */
const deduplicate = (all: ReadonlyArray<Statement>): ReadonlyArray<Statement> => {
  const count = all.length;
  if (count < 2) return all;
  // Open addressing over a power-of-two table at most half full: each slot holds a statement's
  // hash and its position + 1 (0 when empty), probed linearly
  const mask = 2 ** Math.ceil(Math.log2(count * 2)) - 1;
  const hashes = new Int32Array(mask + 1);
  const slots = new Int32Array(mask + 1);
  const unique: Array<Statement> = [];
  all.forEach((state, index) => {
    const hash = state[Hash.symbol]() | 0;
    let masked = hash & mask;
    let duplicate = false;
    for (;;) {
      const slot = slots[masked] ?? 0;
      if (slot === 0) break;
      if (hashes[masked] === hash && sameStatement(state, all[slot - 1] ?? state)) {
        duplicate = true;
        break;
      }
      masked = (masked + 1) & mask;
    }
    if (duplicate) return;
    hashes[masked] = hash;
    slots[masked] = index + 1;
    unique.push(state);
  });
  return unique.length === count ? all : unique;
};

/**
 * An N3 formula (graph term): an unordered set of statements, written
 * `{ ... }`. Duplicate statements are removed (when the statements are first
 * read), and equality is set equality of the statements (blank node labels are compared
 * literally; use `Isomorphism.isomorphic` for a blank-node-aware comparison).
 *
 * @since 0.1.0
 * @category models
 */
export class Formula extends N3Base {
  readonly _tag = 'Formula' as const;
  /** The statements as given (copied), then without duplicates once first read. */
  #statements: ReadonlyArray<Statement>;
  #deduplicated = false;
  constructor(statements: Iterable<Statement>) {
    super();
    this.#statements = globalThis.Array.from(statements);
  }
  /**
   * The statements, without duplicates, in the order first given. They are
   * deduplicated the first time they are read, not when the formula is
   * made, so a formula that is never read (a parse whose result is only
   * checked for errors, a formula a rule discards) costs nothing to dedupe.
   */
  get statements(): ReadonlyArray<Statement> {
    if (!this.#deduplicated) {
      this.#statements = deduplicate(this.#statements);
      this.#deduplicated = true;
    }
    return this.#statements;
  }
  /** The sum of the statements' hashes: the same for the same set, whatever the order. */
  protected override computeHash(): number {
    return Hash.optimize(this.statements.reduce((h, st) => (h + st[Hash.symbol]()) | 0, 0x7b7d));
  }
  /** The number of statements in the formula. */
  get size(): number {
    // Fewer than two statements cannot hold a duplicate
    return this.#statements.length < 2 ? this.#statements.length : this.statements.length;
  }
  protected computeKey(): string {
    if (Array.isReadonlyArrayEmpty(this.statements)) return '{}';
    const keys = Array.sort(
      this.statements.map((state) => state.key),
      Order.String,
    );
    return `{ ${keys.join(' . ')} }`;
  }
  [Symbol.iterator](): Iterator<Statement> {
    return this.statements[Symbol.iterator]();
  }
}

/**
 * Any term that may appear in an N3 statement.
 *
 * @since 0.1.0
 * @category models
 */
export type N3Term =
  | Term.NamedNode
  | Term.BlankNode
  | Term.Literal
  | Term.Variable
  | Collection
  | Formula;

/**
 * A parsed N3 document.
 *
 * @since 0.1.0
 * @category models
 */
export interface Document {
  /** The top-level formula: every statement asserted by the document. */
  readonly formula: Formula;
  /** The prefixes declared by the document (in declaration order). */
  readonly prefixes: PrefixMap.PrefixMap;
  /** The final in-scope base IRI of the document, if any. */
  readonly baseIri: Option.Option<string>;
}

// -----------------------------------------------------------------------------
// Constructors
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category constructors
 */
export const statement = <S extends N3Term, P extends N3Term, O extends N3Term>(
  subject: S,
  predicate: P,
  object: O,
): Statement<S, P, O> => new Statement(subject, predicate, object);

/**
 * @since 0.1.0
 * @category constructors
 */
export const formula = (statements: Iterable<Statement> = []): Formula => new Formula(statements);

/**
 * The empty formula `{}`.
 *
 * @since 0.1.0
 * @category constructors
 */
export const emptyFormula: Formula = new Formula([]);

/**
 * @since 0.1.0
 * @category constructors
 */
export const collection = (items: Iterable<N3Term> = []): Collection =>
  new Collection(globalThis.Array.from(items));

/**
 * Creates a document from a formula.
 *
 * @since 0.1.0
 * @category constructors
 */
export const document = (
  root: Formula,
  options?: { readonly prefixes?: PrefixMap.PrefixMap; readonly baseIri?: string },
): Document => ({
  formula: root,
  prefixes: options?.prefixes ?? PrefixMap.empty,
  baseIri: Option.fromUndefinedOr(options?.baseIri),
});

// -----------------------------------------------------------------------------
// Guards
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category guards
 */
export const isFormula = (input: unknown): input is Formula => input instanceof Formula;

/**
 * @since 0.1.0
 * @category guards
 */
export const isCollection = (input: unknown): input is Collection => input instanceof Collection;

/**
 * @since 0.1.0
 * @category guards
 */
export const isStatement = (input: unknown): input is Statement => input instanceof Statement;

/**
 * Whether a value is an `N3Term` (a core IRI, blank node, literal or
 * variable, or an N3 collection or formula).
 *
 * @since 0.1.0
 * @category guards
 */
export const isN3Term = (input: unknown): input is N3Term =>
  isFormula(input) ||
  isCollection(input) ||
  Term.isNamedNode(input) ||
  Term.isBlankNode(input) ||
  Term.isLiteral(input) ||
  Term.isVariable(input);

// -----------------------------------------------------------------------------
// Inspection
// -----------------------------------------------------------------------------

/**
 * Whether a term, statement or formula is free of variables (recursively).
 *
 * @since 0.1.0
 * @category predicates
 */
export const isGround = (self: N3Term | Statement): boolean => groundness(self);

// Plain refinements rather than `Match`: `isGround` runs for every term it visits.
const groundness = (self: N3Term | Statement): boolean =>
  self instanceof Statement
    ? groundness(self.subject) && groundness(self.predicate) && groundness(self.object)
    : self instanceof Formula
      ? self.statements.every(groundness)
      : self instanceof Collection
        ? self.items.every(groundness)
        : !Guards.isVariable(self);

/** Adds the atoms of `self` that pass `test` to `out`, by key, in order of first occurrence. */
const collect = <A extends N3Term>(
  self: N3Term | Statement,
  test: (t: N3Term) => t is A,
  out: MutableHashMap.MutableHashMap<string, A>,
): void => {
  if (self instanceof Statement) {
    collect(self.subject, test, out);
    collect(self.predicate, test, out);
    collect(self.object, test, out);
  } else if (self instanceof Formula) {
    self.statements.forEach((state) => collect(state, test, out));
  } else if (self instanceof Collection) {
    self.items.forEach((item) => collect(item, test, out));
  } else if (test(self)) {
    MutableHashMap.set(out, self.key, self);
  }
};

/**
 * All distinct variables occurring in a term, statement or formula
 * (including inside nested formulas and collections), in order of first
 * occurrence.
 *
 * @since 0.1.0
 * @category getters
 */
export const variables = (self: N3Term | Statement): ReadonlyArray<Term.Variable> => {
  const out = MutableHashMap.empty<string, Term.Variable>();
  collect(self, Guards.isVariable, out);
  return Array.fromIterable(MutableHashMap.values(out));
};

/**
 * All distinct blank nodes occurring in a term, statement or formula
 * (including inside nested formulas and collections).
 *
 * @since 0.1.0
 * @category getters
 */
export const blankNodes = (self: N3Term | Statement): ReadonlyArray<Term.BlankNode> => {
  const out = MutableHashMap.empty<string, Term.BlankNode>();
  collect(self, Guards.isBlankNode, out);
  return Array.fromIterable(MutableHashMap.values(out));
};

// -----------------------------------------------------------------------------
// Combinators
// -----------------------------------------------------------------------------

/**
 * Applies `f` to every atomic term (IRI, blank node, literal, variable),
 * recursing into collections, statements and nested formulas.
 *
 * @since 0.1.0
 * @category combinators
 */
export function mapTerms<T extends N3Term | Statement>(
  self: T,
  f: (term: Term.NamedNode | Term.BlankNode | Term.Literal | Term.Variable) => N3Term,
): T extends Statement ? Statement : T extends Formula ? Formula : N3Term;
export function mapTerms(
  self: N3Term | Statement,
  transform: (term: Term.NamedNode | Term.BlankNode | Term.Literal | Term.Variable) => N3Term,
): N3Term | Statement {
  return self instanceof Statement ? mapStatement(self, transform) : mapTerm(self, transform);
}

type Atom = Term.NamedNode | Term.BlankNode | Term.Literal | Term.Variable;

// Plain refinements rather than `Match`: `mapTerms` runs for every term it visits.
const mapTerm = (n3Term: N3Term, transform: (term: Atom) => N3Term): N3Term =>
  n3Term instanceof Formula
    ? new Formula(n3Term.statements.map((state) => mapStatement(state, transform)))
    : n3Term instanceof Collection
      ? new Collection(n3Term.items.map((item) => mapTerm(item, transform)))
      : transform(n3Term);

const mapStatement = (state: Statement, transform: (term: Atom) => N3Term): Statement =>
  new Statement(
    mapTerm(state.subject, transform),
    mapTerm(state.predicate, transform),
    mapTerm(state.object, transform),
  );

/**
 * Replaces variables by the terms bound to them (by variable name); unbound
 * variables are kept.
 *
 * @since 0.1.0
 * @category combinators
 */
export function substitute<T extends N3Term | Statement>(
  self: T,
  bindings: ReadonlyMap<string, N3Term>,
): T extends Statement ? Statement : T extends Formula ? Formula : N3Term;
export function substitute(
  self: N3Term | Statement,
  bindings: ReadonlyMap<string, N3Term>,
): N3Term | Statement {
  return mapTerms(self, (target) =>
    Guards.isVariable(target) ? (bindings.get(target.value) ?? target) : target,
  );
}

/**
 * Adds statements to a formula.
 *
 * @since 0.1.0
 * @category combinators
 */
export const addStatements = (self: Formula, statements: Iterable<Statement>): Formula =>
  new Formula([...self.statements, ...statements]);

/**
 * Whether a formula contains a statement.
 *
 * @since 0.1.0
 * @category predicates
 */
export const hasStatement = (self: Formula, candidate: Statement): boolean =>
  self.statements.some((state) => state.key === candidate.key);

// -----------------------------------------------------------------------------
// Schemas
// -----------------------------------------------------------------------------

/**
 * Schema of a formula; its JSON codec is
 * `{ "type": "formula", "statements": [{ subject, predicate, object }, …] }`
 * over JSON N3 terms.
 *
 * @since 0.1.0
 * @category schemas
 */
export const FormulaSchema: Schema.declare<Formula> = Schema.declare(isFormula, {
  identifier: 'Formula',
  toCodecJson: () =>
    Schema.link<Formula>()(
      Schema.Struct({
        type: Schema.tag('formula'),
        statements: Schema.Array(Schema.suspend(() => StatementSchema)),
      }),
      SchemaTransformation.transform({
        decode: (other) => new Formula(other.statements),
        encode: (field) => ({ type: 'formula' as const, statements: field.statements }),
      }),
    ),
});

/**
 * The value a `FormulaSchema` decodes to.
 *
 * @since 0.1.0
 * @category schemas
 */
export type FormulaSchema = typeof FormulaSchema.Type;

/**
 * Schema of a collection; its JSON codec is
 * `{ "type": "collection", "items": [ … ] }` over JSON N3 terms.
 *
 * @since 0.1.0
 * @category schemas
 */
export const CollectionSchema: Schema.declare<Collection> = Schema.declare(isCollection, {
  identifier: 'Collection',
  toCodecJson: () =>
    Schema.link<Collection>()(
      Schema.Struct({
        type: Schema.tag('collection'),
        items: Schema.Array(Schema.suspend(() => N3TermSchema)),
      }),
      SchemaTransformation.transform({
        decode: (other) => new Collection(other.items),
        encode: (current) => ({ type: 'collection' as const, items: current.items }),
      }),
    ),
});

/**
 * The value a `CollectionSchema` decodes to.
 *
 * @since 0.1.0
 * @category schemas
 */
export type CollectionSchema = typeof CollectionSchema.Type;

/**
 * Schema of a statement; its JSON codec is `{ subject, predicate, object }`
 * over JSON N3 terms.
 *
 * @since 0.1.0
 * @category schemas
 */
export const StatementSchema: Schema.declare<Statement> = Schema.declare(isStatement, {
  identifier: 'Statement',
  toCodecJson: () =>
    Schema.link<Statement>()(
      Schema.Struct({
        subject: Schema.suspend(() => N3TermSchema),
        predicate: Schema.suspend(() => N3TermSchema),
        object: Schema.suspend(() => N3TermSchema),
      }),
      SchemaTransformation.transform({
        decode: (other) => new Statement(other.subject, other.predicate, other.object),
        encode: (st) => ({ subject: st.subject, predicate: st.predicate, object: st.object }),
      }),
    ),
});

/**
 * The value a `StatementSchema` decodes to.
 *
 * @since 0.1.0
 * @category schemas
 */
export type StatementSchema = typeof StatementSchema.Type;

/**
 * Schema of any N3 term; its JSON codec is core's `TermJson` term (IRIs,
 * blank nodes, literals, variables) or a JSON collection or formula.
 *
 * @since 0.1.0
 * @category schemas
 */
export const N3TermSchema: Schema.declare<N3Term> = Schema.declare(isN3Term, {
  identifier: 'N3Term',
  toCodecJson: () =>
    Schema.link<N3Term>()(
      Schema.Union([
        Term.NamedNodeSchema,
        Term.BlankNodeSchema,
        Term.LiteralSchema,
        Term.VariableSchema,
        CollectionSchema,
        FormulaSchema,
      ]),
      SchemaTransformation.passthrough(),
    ),
});

/**
 * The value a `N3TermSchema` decodes to.
 *
 * @since 0.1.0
 * @category schemas
 */
export type N3TermSchema = typeof N3TermSchema.Type;

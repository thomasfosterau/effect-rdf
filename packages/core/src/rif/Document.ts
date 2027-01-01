/**
 * RIF Core documents: rules, and the formulas and terms they are made of.
 *
 * Groups are flattened, as grouping means nothing in RIF Core, and annotations
 * are left out.
 *
 * @since 0.9.0
 */
import * as Data from 'effect/Data';
import * as Schema from 'effect/Schema';
import type * as Term from '../Term.ts';

/**
 * A document that is not RIF Core, or a combination of documents and graphs
 * that RIF says to reject.
 *
 * @since 0.9.0
 * @category errors
 */
export class RifError extends Schema.TaggedError<RifError, { readonly brand: unique symbol }>()(
  'RifError',
  { message: Schema.String },
) {}

/**
 * An IRI or a literal. Literals are compared by value, so `1` and `01` are the
 * same `xsd:integer`.
 *
 * @since 0.9.0
 * @category models
 */
export interface Constant {
  readonly _tag: 'Constant';
  readonly term: Term.NamedNode | Term.Literal;
}

/**
 * A `rif:local` constant: a name that means nothing outside its document.
 *
 * @since 0.9.0
 * @category models
 */
export interface Local {
  readonly _tag: 'Local';
  readonly name: string;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface Variable {
  readonly _tag: 'Variable';
  readonly name: string;
}

/**
 * A list. RIF Core has no variables in lists; build one from variables with
 * the `make-list` function.
 *
 * @since 0.9.0
 * @category models
 */
export interface List {
  readonly _tag: 'List';
  readonly items: ReadonlyArray<Expression>;
}

/**
 * The value of a built-in function.
 *
 * @since 0.9.0
 * @category models
 */
export interface Call {
  readonly _tag: 'Call';
  readonly function: Term.NamedNode;
  readonly args: ReadonlyArray<Expression>;
}

/**
 * @since 0.9.0
 * @category models
 */
export type Expression = Constant | Local | Variable | List | Call;

/**
 * Constructors and matchers for `Expression`.
 *
 * @since 0.9.0
 * @category constructors
 */
export const Expression = Data.taggedEnum<Expression>();

/**
 * `predicate(args…)`.
 *
 * @since 0.9.0
 * @category models
 */
export interface Atom {
  readonly _tag: 'Atom';
  readonly predicate: Constant | Local;
  readonly args: ReadonlyArray<Expression>;
}

/**
 * `object[key -> value …]`: a triple for each slot.
 *
 * @since 0.9.0
 * @category models
 */
export interface Frame {
  readonly _tag: 'Frame';
  readonly object: Expression;
  readonly slots: ReadonlyArray<{ readonly key: Expression; readonly value: Expression }>;
}

/**
 * `instance # class`: the same as an `rdf:type` slot.
 *
 * @since 0.9.0
 * @category models
 */
export interface Member {
  readonly _tag: 'Member';
  readonly instance: Expression;
  readonly class: Expression;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface Equal {
  readonly _tag: 'Equal';
  readonly left: Expression;
  readonly right: Expression;
}

/**
 * A built-in predicate.
 *
 * @since 0.9.0
 * @category models
 */
export interface Test {
  readonly _tag: 'Test';
  readonly predicate: Term.NamedNode;
  readonly args: ReadonlyArray<Expression>;
}

/**
 * True when it is empty.
 *
 * @since 0.9.0
 * @category models
 */
export interface And {
  readonly _tag: 'And';
  readonly formulas: ReadonlyArray<Formula>;
}

/**
 * False when it is empty.
 *
 * @since 0.9.0
 * @category models
 */
export interface Or {
  readonly _tag: 'Or';
  readonly formulas: ReadonlyArray<Formula>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface Exists {
  readonly _tag: 'Exists';
  readonly variables: ReadonlyArray<string>;
  readonly formula: Formula;
}

/**
 * A condition: the body of a rule, or a question to ask.
 *
 * @since 0.9.0
 * @category models
 */
export type Formula = Atom | Frame | Member | Equal | Test | And | Or | Exists;

/**
 * Constructors and matchers for `Formula`.
 *
 * @since 0.9.0
 * @category constructors
 */
export const Formula = Data.taggedEnum<Formula>();

/**
 * What a rule can conclude.
 *
 * @since 0.9.0
 * @category models
 */
export type Conclusion = Atom | Frame;

/**
 * A rule: whatever values its variables have, if the body holds then every
 * conclusion does. A fact is a rule with an empty `And` for its body.
 *
 * @since 0.9.0
 * @category models
 */
export interface Rule {
  readonly head: ReadonlyArray<Conclusion>;
  readonly body: Formula;
}

/**
 * Something a document imports: another document, or with a `profile` an RDF
 * graph to be interpreted under that entailment regime.
 *
 * @since 0.9.0
 * @category models
 */
export interface Import {
  readonly location: string;
  readonly profile?: string;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface Document {
  readonly imports: ReadonlyArray<Import>;
  readonly rules: ReadonlyArray<Rule>;
}

/**
 * A document of rules, which imports nothing unless told to.
 *
 * @since 0.9.0
 * @category constructors
 */
export const make = (rules: Iterable<Rule>, imports: Iterable<Import> = []): Document => ({
  rules: [...rules],
  imports: [...imports],
});

/**
 * A rule without a body.
 *
 * @since 0.9.0
 * @category constructors
 */
export const fact = (...head: ReadonlyArray<Conclusion>): Rule => ({
  head,
  body: Formula.And({ formulas: [] }),
});

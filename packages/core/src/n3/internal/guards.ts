/**
 * Class refinements of the core terms, for the walks that test every term
 * they visit (`Term.isVariable` and its siblings check the `TypeId` through
 * a `dual` call first; a class check is one instruction).
 *
 * @internal
 */
import * as Term from '../../Term.ts';

/** @internal */
export const isNamedNode = (input: unknown): input is Term.NamedNode =>
  input instanceof Term.NamedNode;

/** @internal */
export const isBlankNode = (input: unknown): input is Term.BlankNode =>
  input instanceof Term.BlankNode;

/** @internal */
export const isLiteral = (input: unknown): input is Term.Literal => input instanceof Term.Literal;

/** @internal */
export const isVariable = (input: unknown): input is Term.Variable =>
  input instanceof Term.Variable;

/** @internal */
export const isTriple = (input: unknown): input is Term.Triple => input instanceof Term.Triple;

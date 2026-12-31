/**
 * Which joins are evaluated as bind joins: shared by the evaluator, which
 * runs them, and the optimizer, which orders patterns for them.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Predicate from 'effect/Predicate';
import * as Term from '../../Term.ts';
import type * as Algebra from '../Algebra.ts';

/** Operators that can be evaluated with an initial solution (bind join). */
export const bindable = (op: Algebra.Operation): boolean =>
  Predicate.isTagged(op, 'Bgp') ||
  Predicate.isTagged(op, 'Path') ||
  // `SERVICE ?endpoint` is evaluated per solution once `?endpoint` is bound.
  (Predicate.isTagged(op, 'Service') && Term.isVariable(op.name)) ||
  (Predicate.isTagged(op, 'Join') && bindable(op.left) && bindable(op.right));

/** The empty pattern, through which the context solution of an `EXISTS` flows into its pattern. */
export const isUnit = (op: Algebra.Operation): boolean =>
  Predicate.isTagged(op, 'Bgp') && Array.isReadonlyArrayEmpty(op.patterns);

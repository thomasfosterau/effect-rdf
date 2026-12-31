/**
 * OWL 2 data ranges: sets of literals, as in the OWL 2 structural
 * specification (section 7).
 *
 * @since 0.9.0
 */
import * as Data from 'effect/Data';
import type * as Term from '../Term.ts';

/**
 * A named datatype. `rdfs:Literal` holds every literal.
 *
 * @since 0.9.0
 * @category models
 */
export interface Datatype {
  readonly _tag: 'Datatype';
  readonly iri: Term.NamedNode;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DataIntersectionOf {
  readonly _tag: 'DataIntersectionOf';
  readonly operands: ReadonlyArray<DataRange>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DataUnionOf {
  readonly _tag: 'DataUnionOf';
  readonly operands: ReadonlyArray<DataRange>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DataComplementOf {
  readonly _tag: 'DataComplementOf';
  readonly operand: DataRange;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DataOneOf {
  readonly _tag: 'DataOneOf';
  readonly values: ReadonlyArray<Term.Literal>;
}

/**
 * A facet and its value, such as `xsd:minInclusive` and `5`.
 *
 * @since 0.9.0
 * @category models
 */
export interface Facet {
  readonly facet: Term.NamedNode;
  readonly value: Term.Literal;
}

/**
 * The values of a datatype that every facet allows.
 *
 * @since 0.9.0
 * @category models
 */
export interface DatatypeRestriction {
  readonly _tag: 'DatatypeRestriction';
  readonly datatype: Term.NamedNode;
  readonly facets: ReadonlyArray<Facet>;
}

/**
 * A data range.
 *
 * @since 0.9.0
 * @category models
 */
export type DataRange =
  | Datatype
  | DataIntersectionOf
  | DataUnionOf
  | DataComplementOf
  | DataOneOf
  | DatatypeRestriction;

/**
 * Constructors and matchers for `DataRange`.
 *
 * @since 0.9.0
 * @category constructors
 */
export const DataRange = Data.taggedEnum<DataRange>();

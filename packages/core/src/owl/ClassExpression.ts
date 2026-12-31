/**
 * OWL 2 class expressions: sets of individuals, as in the OWL 2 structural
 * specification (section 8), and the property expressions they use.
 *
 * @since 0.9.0
 */
import * as Data from 'effect/Data';
import type * as Term from '../Term.ts';
import type { DataRange } from './DataRange.ts';

/**
 * An individual: a named one, or an anonymous one (a blank node).
 *
 * @since 0.9.0
 * @category models
 */
export type Individual = Term.NamedNode | Term.BlankNode;

/**
 * An object property, or the inverse of one.
 *
 * @since 0.9.0
 * @category models
 */
export interface ObjectProperty {
  readonly iri: Term.NamedNode;
  readonly inverse: boolean;
}

/**
 * @since 0.9.0
 * @category constructors
 */
export const objectProperty = (iri: Term.NamedNode): ObjectProperty => ({ iri, inverse: false });

/**
 * The inverse of an object property.
 *
 * @since 0.9.0
 * @category combinators
 */
export const inverse = (property: ObjectProperty): ObjectProperty => ({
  iri: property.iri,
  inverse: !property.inverse,
});

/**
 * A named class.
 *
 * @since 0.9.0
 * @category models
 */
export interface Class {
  readonly _tag: 'Class';
  readonly iri: Term.NamedNode;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface ObjectIntersectionOf {
  readonly _tag: 'ObjectIntersectionOf';
  readonly operands: ReadonlyArray<ClassExpression>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface ObjectUnionOf {
  readonly _tag: 'ObjectUnionOf';
  readonly operands: ReadonlyArray<ClassExpression>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface ObjectComplementOf {
  readonly _tag: 'ObjectComplementOf';
  readonly operand: ClassExpression;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface ObjectOneOf {
  readonly _tag: 'ObjectOneOf';
  readonly individuals: ReadonlyArray<Individual>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface ObjectSomeValuesFrom {
  readonly _tag: 'ObjectSomeValuesFrom';
  readonly property: ObjectProperty;
  readonly filler: ClassExpression;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface ObjectAllValuesFrom {
  readonly _tag: 'ObjectAllValuesFrom';
  readonly property: ObjectProperty;
  readonly filler: ClassExpression;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface ObjectHasValue {
  readonly _tag: 'ObjectHasValue';
  readonly property: ObjectProperty;
  readonly individual: Individual;
}

/**
 * The individuals a property relates to themselves.
 *
 * @since 0.9.0
 * @category models
 */
export interface ObjectHasSelf {
  readonly _tag: 'ObjectHasSelf';
  readonly property: ObjectProperty;
}

/**
 * The individuals a property relates to at least (`Min`), at most (`Max`) or
 * exactly (`Exact`) `cardinality` instances of `filler`.
 *
 * @since 0.9.0
 * @category models
 */
export interface ObjectCardinality {
  readonly _tag: 'ObjectCardinality';
  readonly bound: Bound;
  readonly cardinality: number;
  readonly property: ObjectProperty;
  readonly filler: ClassExpression;
}

/**
 * Which way a cardinality bounds the count.
 *
 * @since 0.9.0
 * @category models
 */
export type Bound = 'Min' | 'Max' | 'Exact';

/**
 * @since 0.9.0
 * @category models
 */
export interface DataSomeValuesFrom {
  readonly _tag: 'DataSomeValuesFrom';
  readonly property: Term.NamedNode;
  readonly range: DataRange;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DataAllValuesFrom {
  readonly _tag: 'DataAllValuesFrom';
  readonly property: Term.NamedNode;
  readonly range: DataRange;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DataHasValue {
  readonly _tag: 'DataHasValue';
  readonly property: Term.NamedNode;
  readonly value: Term.Literal;
}

/**
 * The individuals with at least (`Min`), at most (`Max`) or exactly (`Exact`)
 * `cardinality` values of a property in `range`.
 *
 * @since 0.9.0
 * @category models
 */
export interface DataCardinality {
  readonly _tag: 'DataCardinality';
  readonly bound: Bound;
  readonly cardinality: number;
  readonly property: Term.NamedNode;
  readonly range: DataRange;
}

/**
 * A class expression.
 *
 * @since 0.9.0
 * @category models
 */
export type ClassExpression =
  | Class
  | ObjectIntersectionOf
  | ObjectUnionOf
  | ObjectComplementOf
  | ObjectOneOf
  | ObjectSomeValuesFrom
  | ObjectAllValuesFrom
  | ObjectHasValue
  | ObjectHasSelf
  | ObjectCardinality
  | DataSomeValuesFrom
  | DataAllValuesFrom
  | DataHasValue
  | DataCardinality;

/**
 * Constructors and matchers for `ClassExpression`.
 *
 * @since 0.9.0
 * @category constructors
 */
export const ClassExpression = Data.taggedEnum<ClassExpression>();

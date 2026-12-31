/**
 * OWL 2 axioms, as in the OWL 2 structural specification (section 9), without
 * the annotation axioms, which entail nothing.
 *
 * @since 0.9.0
 */
import * as Data from 'effect/Data';
import type * as Term from '../Term.ts';
import type { ClassExpression, Individual, ObjectProperty } from './ClassExpression.ts';
import type { DataRange } from './DataRange.ts';

/**
 * What an IRI names. One IRI can name several.
 *
 * @since 0.9.0
 * @category models
 */
export type EntityKind =
  | 'Class'
  | 'ObjectProperty'
  | 'DataProperty'
  | 'AnnotationProperty'
  | 'Datatype'
  | 'NamedIndividual';

/**
 * @since 0.9.0
 * @category models
 */
export interface Declaration {
  readonly _tag: 'Declaration';
  readonly kind: EntityKind;
  readonly iri: Term.NamedNode;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface SubClassOf {
  readonly _tag: 'SubClassOf';
  readonly subClass: ClassExpression;
  readonly superClass: ClassExpression;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface EquivalentClasses {
  readonly _tag: 'EquivalentClasses';
  readonly classes: ReadonlyArray<ClassExpression>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DisjointClasses {
  readonly _tag: 'DisjointClasses';
  readonly classes: ReadonlyArray<ClassExpression>;
}

/**
 * A class that is the union of others, no two of which share an instance.
 *
 * @since 0.9.0
 * @category models
 */
export interface DisjointUnion {
  readonly _tag: 'DisjointUnion';
  readonly iri: Term.NamedNode;
  readonly classes: ReadonlyArray<ClassExpression>;
}

/**
 * What the properties of `chain` relate one after another, `superProperty`
 * relates. A chain of one property is a plain sub-property axiom.
 *
 * @since 0.9.0
 * @category models
 */
export interface SubObjectPropertyOf {
  readonly _tag: 'SubObjectPropertyOf';
  readonly chain: ReadonlyArray<ObjectProperty>;
  readonly superProperty: ObjectProperty;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface EquivalentObjectProperties {
  readonly _tag: 'EquivalentObjectProperties';
  readonly properties: ReadonlyArray<ObjectProperty>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DisjointObjectProperties {
  readonly _tag: 'DisjointObjectProperties';
  readonly properties: ReadonlyArray<ObjectProperty>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface InverseObjectProperties {
  readonly _tag: 'InverseObjectProperties';
  readonly first: ObjectProperty;
  readonly second: ObjectProperty;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface ObjectPropertyDomain {
  readonly _tag: 'ObjectPropertyDomain';
  readonly property: ObjectProperty;
  readonly domain: ClassExpression;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface ObjectPropertyRange {
  readonly _tag: 'ObjectPropertyRange';
  readonly property: ObjectProperty;
  readonly range: ClassExpression;
}

/**
 * @since 0.9.0
 * @category models
 */
export type Characteristic =
  | 'Functional'
  | 'InverseFunctional'
  | 'Reflexive'
  | 'Irreflexive'
  | 'Symmetric'
  | 'Asymmetric'
  | 'Transitive';

/**
 * @since 0.9.0
 * @category models
 */
export interface ObjectPropertyCharacteristic {
  readonly _tag: 'ObjectPropertyCharacteristic';
  readonly characteristic: Characteristic;
  readonly property: ObjectProperty;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface SubDataPropertyOf {
  readonly _tag: 'SubDataPropertyOf';
  readonly subProperty: Term.NamedNode;
  readonly superProperty: Term.NamedNode;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface EquivalentDataProperties {
  readonly _tag: 'EquivalentDataProperties';
  readonly properties: ReadonlyArray<Term.NamedNode>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DisjointDataProperties {
  readonly _tag: 'DisjointDataProperties';
  readonly properties: ReadonlyArray<Term.NamedNode>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DataPropertyDomain {
  readonly _tag: 'DataPropertyDomain';
  readonly property: Term.NamedNode;
  readonly domain: ClassExpression;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DataPropertyRange {
  readonly _tag: 'DataPropertyRange';
  readonly property: Term.NamedNode;
  readonly range: DataRange;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface FunctionalDataProperty {
  readonly _tag: 'FunctionalDataProperty';
  readonly property: Term.NamedNode;
}

/**
 * Gives a data range a name.
 *
 * @since 0.9.0
 * @category models
 */
export interface DatatypeDefinition {
  readonly _tag: 'DatatypeDefinition';
  readonly iri: Term.NamedNode;
  readonly range: DataRange;
}

/**
 * Two named instances of `keyed` that share a value for each property are the
 * same individual.
 *
 * @since 0.9.0
 * @category models
 */
export interface HasKey {
  readonly _tag: 'HasKey';
  readonly keyed: ClassExpression;
  readonly objectProperties: ReadonlyArray<ObjectProperty>;
  readonly dataProperties: ReadonlyArray<Term.NamedNode>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface SameIndividual {
  readonly _tag: 'SameIndividual';
  readonly individuals: ReadonlyArray<Individual>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface DifferentIndividuals {
  readonly _tag: 'DifferentIndividuals';
  readonly individuals: ReadonlyArray<Individual>;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface ClassAssertion {
  readonly _tag: 'ClassAssertion';
  readonly type: ClassExpression;
  readonly individual: Individual;
}

/**
 * That a property relates two individuals, or that it does not (`negative`).
 *
 * @since 0.9.0
 * @category models
 */
export interface ObjectPropertyAssertion {
  readonly _tag: 'ObjectPropertyAssertion';
  readonly negative: boolean;
  readonly property: ObjectProperty;
  readonly subject: Individual;
  readonly object: Individual;
}

/**
 * That a property gives an individual a value, or that it does not (`negative`).
 *
 * @since 0.9.0
 * @category models
 */
export interface DataPropertyAssertion {
  readonly _tag: 'DataPropertyAssertion';
  readonly negative: boolean;
  readonly property: Term.NamedNode;
  readonly subject: Individual;
  readonly value: Term.Literal;
}

/**
 * An axiom.
 *
 * @since 0.9.0
 * @category models
 */
export type Axiom =
  | Declaration
  | SubClassOf
  | EquivalentClasses
  | DisjointClasses
  | DisjointUnion
  | SubObjectPropertyOf
  | EquivalentObjectProperties
  | DisjointObjectProperties
  | InverseObjectProperties
  | ObjectPropertyDomain
  | ObjectPropertyRange
  | ObjectPropertyCharacteristic
  | SubDataPropertyOf
  | EquivalentDataProperties
  | DisjointDataProperties
  | DataPropertyDomain
  | DataPropertyRange
  | FunctionalDataProperty
  | DatatypeDefinition
  | HasKey
  | SameIndividual
  | DifferentIndividuals
  | ClassAssertion
  | ObjectPropertyAssertion
  | DataPropertyAssertion;

/**
 * Constructors and matchers for `Axiom`.
 *
 * @since 0.9.0
 * @category constructors
 */
export const Axiom = Data.taggedEnum<Axiom>();

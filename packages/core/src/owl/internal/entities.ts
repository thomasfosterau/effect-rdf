/**
 * Walks an axiom, replacing the entities in it.
 *
 * @internal
 */
import * as Match from 'effect/Match';
import type * as Term from '../../Term.ts';
import type { Axiom } from '../Axiom.ts';
import type { ClassExpression, Individual, ObjectProperty } from '../ClassExpression.ts';
import type { DataRange } from '../DataRange.ts';

/**
 * What to put in place of each entity. A named individual is an IRI, and an
 * anonymous one a blank node.
 *
 * @internal
 */
export interface Visitor {
  readonly Class: (iri: Term.NamedNode) => Term.NamedNode;
  readonly ObjectProperty: (iri: Term.NamedNode) => Term.NamedNode;
  readonly DataProperty: (iri: Term.NamedNode) => Term.NamedNode;
  readonly Datatype: (iri: Term.NamedNode) => Term.NamedNode;
  readonly Individual: (individual: Individual) => Individual;
  /** A value a property is said to have; not one that a data range lists. */
  readonly Literal: (literal: Term.Literal) => Term.Literal;
}

const mapProperty = (property: ObjectProperty, visitor: Visitor): ObjectProperty => ({
  iri: visitor.ObjectProperty(property.iri),
  inverse: property.inverse,
});

const mapRange = (range: DataRange, visitor: Visitor): DataRange =>
  Match.valueTags(range, {
    Datatype: (named): DataRange => ({ ...named, iri: visitor.Datatype(named.iri) }),
    DataIntersectionOf: (all) => ({
      ...all,
      operands: all.operands.map((operand) => mapRange(operand, visitor)),
    }),
    DataUnionOf: (some) => ({
      ...some,
      operands: some.operands.map((operand) => mapRange(operand, visitor)),
    }),
    DataComplementOf: (not) => ({ ...not, operand: mapRange(not.operand, visitor) }),
    DataOneOf: (oneOf) => oneOf,
    DatatypeRestriction: (restriction) => ({
      ...restriction,
      datatype: visitor.Datatype(restriction.datatype),
    }),
  });

/**
 * @internal
 */
export const mapClass = (self: ClassExpression, visitor: Visitor): ClassExpression => {
  const each = (operands: ReadonlyArray<ClassExpression>) =>
    operands.map((operand) => mapClass(operand, visitor));
  return Match.valueTags(self, {
    Class: (named): ClassExpression => ({ ...named, iri: visitor.Class(named.iri) }),
    ObjectIntersectionOf: (all) => ({ ...all, operands: each(all.operands) }),
    ObjectUnionOf: (some) => ({ ...some, operands: each(some.operands) }),
    ObjectComplementOf: (not) => ({ ...not, operand: mapClass(not.operand, visitor) }),
    ObjectOneOf: (oneOf) => ({
      ...oneOf,
      individuals: oneOf.individuals.map((individual) => visitor.Individual(individual)),
    }),
    ObjectSomeValuesFrom: (some) => ({
      ...some,
      property: mapProperty(some.property, visitor),
      filler: mapClass(some.filler, visitor),
    }),
    ObjectAllValuesFrom: (all) => ({
      ...all,
      property: mapProperty(all.property, visitor),
      filler: mapClass(all.filler, visitor),
    }),
    ObjectHasValue: (has) => ({
      ...has,
      property: mapProperty(has.property, visitor),
      individual: visitor.Individual(has.individual),
    }),
    ObjectHasSelf: (has) => ({ ...has, property: mapProperty(has.property, visitor) }),
    ObjectCardinality: (count) => ({
      ...count,
      property: mapProperty(count.property, visitor),
      filler: mapClass(count.filler, visitor),
    }),
    DataSomeValuesFrom: (some) => ({
      ...some,
      property: visitor.DataProperty(some.property),
      range: mapRange(some.range, visitor),
    }),
    DataAllValuesFrom: (all) => ({
      ...all,
      property: visitor.DataProperty(all.property),
      range: mapRange(all.range, visitor),
    }),
    DataHasValue: (has) => ({
      ...has,
      property: visitor.DataProperty(has.property),
      value: visitor.Literal(has.value),
    }),
    DataCardinality: (count) => ({
      ...count,
      property: visitor.DataProperty(count.property),
      range: mapRange(count.range, visitor),
    }),
  });
};

/**
 * @internal
 */
export const mapAxiom = (self: Axiom, visitor: Visitor): Axiom => {
  const cls = (expression: ClassExpression) => mapClass(expression, visitor);
  const property = (expression: ObjectProperty) => mapProperty(expression, visitor);
  const data = (iri: Term.NamedNode) => visitor.DataProperty(iri);
  const individual = (term: Individual) => visitor.Individual(term);
  return Match.valueTags(self, {
    Declaration: (axiom): Axiom => {
      if (axiom.kind === 'NamedIndividual') {
        visitor.Individual(axiom.iri);
        return axiom;
      }
      return axiom.kind === 'AnnotationProperty'
        ? axiom
        : { ...axiom, iri: visitor[axiom.kind](axiom.iri) };
    },
    SubClassOf: (axiom) => ({
      ...axiom,
      subClass: cls(axiom.subClass),
      superClass: cls(axiom.superClass),
    }),
    EquivalentClasses: (axiom) => ({ ...axiom, classes: axiom.classes.map(cls) }),
    DisjointClasses: (axiom) => ({ ...axiom, classes: axiom.classes.map(cls) }),
    DisjointUnion: (axiom) => ({
      ...axiom,
      iri: visitor.Class(axiom.iri),
      classes: axiom.classes.map(cls),
    }),
    SubObjectPropertyOf: (axiom) => ({
      ...axiom,
      chain: axiom.chain.map(property),
      superProperty: property(axiom.superProperty),
    }),
    EquivalentObjectProperties: (axiom) => ({
      ...axiom,
      properties: axiom.properties.map(property),
    }),
    DisjointObjectProperties: (axiom) => ({ ...axiom, properties: axiom.properties.map(property) }),
    InverseObjectProperties: (axiom) => ({
      ...axiom,
      first: property(axiom.first),
      second: property(axiom.second),
    }),
    ObjectPropertyDomain: (axiom) => ({
      ...axiom,
      property: property(axiom.property),
      domain: cls(axiom.domain),
    }),
    ObjectPropertyRange: (axiom) => ({
      ...axiom,
      property: property(axiom.property),
      range: cls(axiom.range),
    }),
    ObjectPropertyCharacteristic: (axiom) => ({ ...axiom, property: property(axiom.property) }),
    SubDataPropertyOf: (axiom) => ({
      ...axiom,
      subProperty: data(axiom.subProperty),
      superProperty: data(axiom.superProperty),
    }),
    EquivalentDataProperties: (axiom) => ({ ...axiom, properties: axiom.properties.map(data) }),
    DisjointDataProperties: (axiom) => ({ ...axiom, properties: axiom.properties.map(data) }),
    DataPropertyDomain: (axiom) => ({
      ...axiom,
      property: data(axiom.property),
      domain: cls(axiom.domain),
    }),
    DataPropertyRange: (axiom) => ({
      ...axiom,
      property: data(axiom.property),
      range: mapRange(axiom.range, visitor),
    }),
    FunctionalDataProperty: (axiom) => ({ ...axiom, property: data(axiom.property) }),
    DatatypeDefinition: (axiom) => ({
      ...axiom,
      iri: visitor.Datatype(axiom.iri),
      range: mapRange(axiom.range, visitor),
    }),
    HasKey: (axiom) => ({
      ...axiom,
      keyed: cls(axiom.keyed),
      objectProperties: axiom.objectProperties.map(property),
      dataProperties: axiom.dataProperties.map(data),
    }),
    SameIndividual: (axiom) => ({ ...axiom, individuals: axiom.individuals.map(individual) }),
    DifferentIndividuals: (axiom) => ({ ...axiom, individuals: axiom.individuals.map(individual) }),
    ClassAssertion: (axiom) => ({
      ...axiom,
      type: cls(axiom.type),
      individual: individual(axiom.individual),
    }),
    ObjectPropertyAssertion: (axiom) => ({
      ...axiom,
      property: property(axiom.property),
      subject: individual(axiom.subject),
      object: individual(axiom.object),
    }),
    DataPropertyAssertion: (axiom) => ({
      ...axiom,
      property: data(axiom.property),
      subject: individual(axiom.subject),
      value: visitor.Literal(axiom.value),
    }),
  });
};

/**
 * Finite interpretations of OWL 2 ontologies, checked against the direct
 * semantics by evaluating it literally: the oracle for the reasoner.
 */
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import type { Axiom, Characteristic } from '../../../src/owl/Axiom.ts';
import type {
  ClassExpression,
  Individual,
  ObjectProperty,
} from '../../../src/owl/ClassExpression.ts';
import type { DataRange } from '../../../src/owl/DataRange.ts';
import * as Ranges from '../../../src/owl/internal/ranges.ts';
import { owl, rdfs } from '../../../src/Vocab.ts';

export interface Interpretation {
  /** The elements are the numbers below this. */
  readonly size: number;
  readonly values: ReadonlyArray<Ranges.Value>;
  readonly hasClass: (iri: string, element: number) => boolean;
  readonly related: (iri: string, from: number, to: number) => boolean;
  /** Whether a data property gives an element the value with this index. */
  readonly hasValue: (iri: string, element: number, value: number) => boolean;
  readonly denotes: (individual: Individual) => number;
}

const below = (count: number): ReadonlyArray<number> =>
  Array.from({ length: count }, (_, index) => index);

const sized = (bound: string, count: number, cardinality: number): boolean =>
  bound === 'Min'
    ? count >= cardinality
    : bound === 'Max'
      ? count <= cardinality
      : count === cardinality;

const relates = (
  it: Interpretation,
  { iri, inverse }: ObjectProperty,
  from: number,
  to: number,
) => {
  if (iri.value === owl.topObjectProperty.value) return true;
  if (iri.value === owl.bottomObjectProperty.value) return false;
  return inverse ? it.related(iri.value, to, from) : it.related(iri.value, from, to);
};

const inRange = (range: DataRange, value: Ranges.Value): boolean =>
  Match.valueTags(range, {
    Datatype: ({ iri }) =>
      iri.value === rdfs.Literal.value ||
      Ranges.contains({ _tag: 'Type', datatype: iri.value, facets: [] }, value),
    DataIntersectionOf: ({ operands }) => operands.every((operand) => inRange(operand, value)),
    DataUnionOf: ({ operands }) => operands.some((operand) => inRange(operand, value)),
    DataComplementOf: ({ operand }) => !inRange(operand, value),
    DataOneOf: ({ values }) =>
      values.some((literal) =>
        Option.exists(Ranges.valueOf(literal), (other) => other.key === value.key),
      ),
    DatatypeRestriction: ({ datatype, facets }) =>
      Ranges.contains(
        {
          _tag: 'Type',
          datatype: datatype.value,
          facets: facets.flatMap(({ facet, value: bound }) =>
            Option.toArray(
              Option.map(Ranges.valueOf(bound), (known) => ({
                name: facet.value.split('#')[1] ?? '',
                value: known,
              })),
            ),
          ),
        },
        value,
      ),
  });

const isInstance = (it: Interpretation, cls: ClassExpression, element: number): boolean => {
  const objects = (property: ObjectProperty) =>
    below(it.size).filter((other) => relates(it, property, element, other));
  const values = (iri: string) => it.values.filter((_, index) => it.hasValue(iri, element, index));
  return Match.valueTags(cls, {
    Class: ({ iri }) =>
      iri.value === owl.Thing.value ||
      (iri.value !== owl.Nothing.value && it.hasClass(iri.value, element)),
    ObjectIntersectionOf: ({ operands }) =>
      operands.every((operand) => isInstance(it, operand, element)),
    ObjectUnionOf: ({ operands }) => operands.some((operand) => isInstance(it, operand, element)),
    ObjectComplementOf: ({ operand }) => !isInstance(it, operand, element),
    ObjectOneOf: ({ individuals }) =>
      individuals.some((individual) => it.denotes(individual) === element),
    ObjectSomeValuesFrom: ({ property, filler }) =>
      objects(property).some((other) => isInstance(it, filler, other)),
    ObjectAllValuesFrom: ({ property, filler }) =>
      objects(property).every((other) => isInstance(it, filler, other)),
    ObjectHasValue: ({ property, individual }) =>
      relates(it, property, element, it.denotes(individual)),
    ObjectHasSelf: ({ property }) => relates(it, property, element, element),
    ObjectCardinality: ({ bound, cardinality, property, filler }) =>
      sized(
        bound,
        objects(property).filter((other) => isInstance(it, filler, other)).length,
        cardinality,
      ),
    DataSomeValuesFrom: ({ property, range }) =>
      values(property.value).some((value) => inRange(range, value)),
    DataAllValuesFrom: ({ property, range }) =>
      values(property.value).every((value) => inRange(range, value)),
    DataHasValue: ({ property, value }) =>
      Option.exists(Ranges.valueOf(value), ({ key }) =>
        values(property.value).some((other) => other.key === key),
      ),
    DataCardinality: ({ bound, cardinality, property, range }) =>
      sized(
        bound,
        values(property.value).filter((value) => inRange(range, value)).length,
        cardinality,
      ),
  });
};

const pairs = <A>(items: ReadonlyArray<A>): ReadonlyArray<readonly [A, A]> =>
  items.flatMap((left, index) =>
    items.slice(index + 1).map((right): readonly [A, A] => [left, right]),
  );

const hasCharacteristic = (
  it: Interpretation,
  characteristic: Characteristic,
  property: ObjectProperty,
): boolean => {
  const all = below(it.size);
  const has = (from: number, to: number) => relates(it, property, from, to);
  const each = (test: (one: number, two: number, three: number) => boolean) =>
    all.every((one) => all.every((two) => all.every((three) => test(one, two, three))));
  const tests: Record<Characteristic, () => boolean> = {
    Functional: () =>
      each((one, two, three) => !has(one, two) || !has(one, three) || two === three),
    InverseFunctional: () =>
      each((one, two, three) => !has(two, one) || !has(three, one) || two === three),
    Reflexive: () => all.every((one) => has(one, one)),
    Irreflexive: () => !all.some((one) => has(one, one)),
    Symmetric: () => each((one, two) => !has(one, two) || has(two, one)),
    Asymmetric: () => each((one, two) => !has(one, two) || !has(two, one)),
    Transitive: () =>
      each((one, two, three) => !has(one, two) || !has(two, three) || has(one, three)),
  };
  return tests[characteristic]();
};

const same = (tests: ReadonlyArray<boolean>) => new Set(tests).size < 2;

/** Whether an axiom is true. */
export const satisfies = (it: Interpretation, axiom: Axiom): boolean => {
  const all = below(it.size);
  const is = (cls: ClassExpression) => (element: number) => isInstance(it, cls, element);
  const everyPair = (test: (one: number, two: number) => boolean) =>
    all.every((one) => all.every((two) => test(one, two)));
  const everyValue = (test: (one: number, index: number) => boolean) =>
    all.every((one) => it.values.every((_, index) => test(one, index)));
  const valueIndex = (key: string) => it.values.findIndex((value) => value.key === key);
  return Match.valueTags(axiom, {
    Declaration: () => true,
    SubClassOf: ({ subClass, superClass }) =>
      all.every((one) => !is(subClass)(one) || is(superClass)(one)),
    EquivalentClasses: ({ classes }) =>
      all.every((one) => same(classes.map((cls) => is(cls)(one)))),
    DisjointClasses: ({ classes }) =>
      all.every((one) => classes.filter((cls) => is(cls)(one)).length < 2),
    DisjointUnion: ({ iri, classes }) =>
      all.every(
        (one) =>
          classes.filter((cls) => is(cls)(one)).length === Number(it.hasClass(iri.value, one)),
      ),
    SubObjectPropertyOf: ({ chain, superProperty }) =>
      all.every((one) =>
        chain
          .reduce<ReadonlyArray<number>>(
            (reached, property) =>
              all.filter((three) => reached.some((two) => relates(it, property, two, three))),
            [one],
          )
          .every((two) => relates(it, superProperty, one, two)),
      ),
    EquivalentObjectProperties: ({ properties }) =>
      everyPair((one, two) => same(properties.map((property) => relates(it, property, one, two)))),
    DisjointObjectProperties: ({ properties }) =>
      everyPair(
        (one, two) => properties.filter((property) => relates(it, property, one, two)).length < 2,
      ),
    InverseObjectProperties: ({ first, second }) =>
      everyPair((one, two) => relates(it, first, one, two) === relates(it, second, two, one)),
    ObjectPropertyDomain: ({ property, domain }) =>
      everyPair((one, two) => !relates(it, property, one, two) || is(domain)(one)),
    ObjectPropertyRange: ({ property, range }) =>
      everyPair((one, two) => !relates(it, property, one, two) || is(range)(two)),
    ObjectPropertyCharacteristic: ({ characteristic, property }) =>
      hasCharacteristic(it, characteristic, property),
    SubDataPropertyOf: ({ subProperty, superProperty }) =>
      everyValue(
        (one, index) =>
          !it.hasValue(subProperty.value, one, index) ||
          it.hasValue(superProperty.value, one, index),
      ),
    EquivalentDataProperties: ({ properties }) =>
      everyValue((one, index) => same(properties.map((iri) => it.hasValue(iri.value, one, index)))),
    DisjointDataProperties: ({ properties }) =>
      everyValue(
        (one, index) => properties.filter((iri) => it.hasValue(iri.value, one, index)).length < 2,
      ),
    DataPropertyDomain: ({ property, domain }) =>
      everyValue((one, index) => !it.hasValue(property.value, one, index) || is(domain)(one)),
    DataPropertyRange: ({ property, range }) =>
      all.every((one) =>
        it.values.every(
          (value, index) => !it.hasValue(property.value, one, index) || inRange(range, value),
        ),
      ),
    FunctionalDataProperty: ({ property }) =>
      all.every(
        (one) => it.values.filter((_, index) => it.hasValue(property.value, one, index)).length < 2,
      ),
    DatatypeDefinition: () => true,
    HasKey: ({ keyed, objectProperties, dataProperties }) => {
      const named = new Set(namedElements(it, all));
      return pairs([...named].filter(is(keyed))).every(
        ([one, two]) =>
          !objectProperties.every((property) =>
            [...named].some(
              (three) => relates(it, property, one, three) && relates(it, property, two, three),
            ),
          ) ||
          !dataProperties.every((iri) =>
            it.values.some(
              (_, index) =>
                it.hasValue(iri.value, one, index) && it.hasValue(iri.value, two, index),
            ),
          ),
      );
    },
    SameIndividual: ({ individuals }) => new Set(individuals.map(it.denotes)).size < 2,
    DifferentIndividuals: ({ individuals }) =>
      new Set(individuals.map(it.denotes)).size === individuals.length,
    ClassAssertion: ({ type, individual }) => is(type)(it.denotes(individual)),
    ObjectPropertyAssertion: ({ negative, property, subject, object }) =>
      relates(it, property, it.denotes(subject), it.denotes(object)) !== negative,
    DataPropertyAssertion: ({ negative, property, subject, value }) =>
      Option.exists(
        Ranges.valueOf(value),
        ({ key }) => it.hasValue(property.value, it.denotes(subject), valueIndex(key)) !== negative,
      ),
  });
};

/** The elements that the named individuals denote. */
export const individuals: Array<Individual> = [];

const namedElements = (it: Interpretation, all: ReadonlyArray<number>) =>
  all.filter((one) => individuals.some((individual) => it.denotes(individual) === one));

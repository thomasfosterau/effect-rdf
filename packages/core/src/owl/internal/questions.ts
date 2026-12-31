/**
 * Entailment as inconsistency: an ontology entails an axiom when no model has
 * a counterexample to it. A question describes one kind of counterexample.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Match from 'effect/Match';
import { owl } from '../../Vocab.ts';
import type { Axiom, Characteristic, HasKey, ObjectPropertyCharacteristic } from '../Axiom.ts';
import type { ClassExpression, ObjectProperty } from '../ClassExpression.ts';
import type { DataRange } from '../DataRange.ts';
import type { Knowledge } from './knowledge.ts';
import type { Tableau } from './tableau.ts';

/**
 * States a counterexample in a tableau.
 *
 * @internal
 */
export type Question = (tableau: Tableau) => void;

const NO_DEPS: ReadonlyArray<number> = [];

/**
 * That something is in a concept.
 *
 * @internal
 */
export const something =
  (concept: number): Question =>
  (tableau) =>
    tableau.add(tableau.something(), concept, NO_DEPS);

/**
 * That an individual is in a concept.
 *
 * @internal
 */
export const isIn =
  (individual: number, concept: number): Question =>
  (tableau) =>
    tableau.add(tableau.root(individual), concept, NO_DEPS);

const link = (tableau: Tableau, from: number, role: number, to: number): void => {
  // The top property relates everything already.
  if (!tableau.kb.isUniversal(role)) tableau.connect(from, role, to, NO_DEPS);
};

/** Each two of the values, in one order. */
const pairs = <A>(values: ReadonlyArray<A>): ReadonlyArray<readonly [A, A]> =>
  values.flatMap((left, index) =>
    values.slice(index + 1).map((right): readonly [A, A] => [left, right]),
  );

/** Each value with the next, and the last with the first. */
const cycle = <A>(values: ReadonlyArray<A>): ReadonlyArray<readonly [A, A]> =>
  values.length < 2
    ? []
    : values.flatMap((left, index) =>
        Array.fromNullishOr(values[(index + 1) % values.length]).map((right): readonly [A, A] => [
          left,
          right,
        ]),
      );

/**
 * The counterexamples to an axiom: it is entailed when none is possible.
 *
 * @internal
 */
export const counterexamples = (kb: Knowledge, axiom: Axiom): ReadonlyArray<Question> => {
  const first = kb.fresh('a');
  const second = kb.fresh('b');
  const third = kb.fresh('c');
  const cls = (expression: ClassExpression): number => kb.concept(expression);
  const role = (property: ObjectProperty): number => kb.role(property);
  const inverse = (number: number): number => kb.roles.inverse(number);
  const isNot = (individual: number): number => kb.not(kb.nominal(individual));
  const subClass = (sub: number, sup: number): Question => something(kb.and([sub, kb.not(sup)]));

  /** A chain of roles from one individual to another that `sup` does not relate. */
  const subProperty =
    (chain: ReadonlyArray<number>, sup: number): Question =>
    (tableau) => {
      const to = tableau.root(second);
      const from = tableau.root(first);
      chain.reduce((at, step, index) => {
        const next = index === chain.length - 1 ? to : tableau.something();
        link(tableau, at, step, next);
        return next;
      }, from);
      tableau.add(from, kb.all(sup, isNot(second)), NO_DEPS);
    };
  const both =
    (left: number, right: number): Question =>
    (tableau) => {
      link(tableau, tableau.root(first), left, tableau.root(second));
      link(tableau, tableau.root(first), right, tableau.root(second));
    };
  const functional =
    (property: number): Question =>
    (tableau) => {
      link(tableau, tableau.root(first), property, tableau.root(second));
      link(tableau, tableau.root(first), property, tableau.root(third));
      tableau.distinct(tableau.root(second), tableau.root(third), NO_DEPS);
    };
  const characteristics: Record<Characteristic, (property: number) => Question> = {
    Functional: functional,
    InverseFunctional: (property) => functional(inverse(property)),
    Reflexive: (property) => isIn(first, kb.all(property, isNot(first))),
    Irreflexive: (property) => (tableau) =>
      link(tableau, tableau.root(first), property, tableau.root(first)),
    Symmetric: (property) => subProperty([property], inverse(property)),
    Asymmetric: (property) => both(property, inverse(property)),
    Transitive: (property) => subProperty([property, property], property),
  };

  const subDataProperty = (sub: number, sup: number): Question => {
    const without = kb.all(sup, isNot(second));
    return (tableau) => {
      tableau.connect(tableau.root(first), sub, tableau.value(second), NO_DEPS);
      tableau.add(tableau.root(first), without, NO_DEPS);
    };
  };
  const dataProperties = (
    properties: ReadonlyArray<readonly [ObjectProperty['iri'], ObjectProperty['iri']]>,
  ): ReadonlyArray<Question> =>
    properties
      .filter(([, sup]) => sup.value !== owl.topDataProperty.value)
      .map(([sub, sup]) => subDataProperty(kb.dataRole(sub), kb.dataRole(sup)));
  const subRange = (sub: DataRange, sup: DataRange): Question => {
    const outside = kb.and([kb.range(sub), kb.not(kb.range(sup))]);
    return (tableau) => tableau.add(tableau.value(second), outside, NO_DEPS);
  };

  return Match.valueTags(axiom, {
    Declaration: (): ReadonlyArray<Question> => [],
    SubClassOf: (sub) => [subClass(cls(sub.subClass), cls(sub.superClass))],
    EquivalentClasses: ({ classes }) =>
      cycle(classes.map(cls)).map(([left, right]) => subClass(left, right)),
    DisjointClasses: ({ classes }) =>
      pairs(classes.map(cls)).map(([left, right]) => something(kb.and([left, right]))),
    DisjointUnion: ({ iri, classes }) => {
      const parts = classes.map(cls);
      const name = kb.className(iri);
      return [
        subClass(name, kb.or(parts)),
        subClass(kb.or(parts), name),
        ...pairs(parts).map(([left, right]) => something(kb.and([left, right]))),
      ];
    },
    SubObjectPropertyOf: ({ chain, superProperty }) => [
      subProperty(chain.map(role), role(superProperty)),
    ],
    EquivalentObjectProperties: ({ properties }) =>
      cycle(properties.map(role)).map(([left, right]) => subProperty([left], right)),
    DisjointObjectProperties: ({ properties }) =>
      pairs(properties.map(role)).map(([left, right]) => both(left, right)),
    InverseObjectProperties: (axiom_) =>
      cycle([role(axiom_.first), inverse(role(axiom_.second))]).map(([left, right]) =>
        subProperty([left], right),
      ),
    ObjectPropertyDomain: ({ property, domain }) => [
      subClass(kb.min(1, role(property), 0), cls(domain)),
    ],
    ObjectPropertyRange: ({ property, range }) => [
      something(kb.min(1, role(property), kb.not(cls(range)))),
    ],
    ObjectPropertyCharacteristic: ({ characteristic, property }: ObjectPropertyCharacteristic) => [
      characteristics[characteristic](role(property)),
    ],
    SubDataPropertyOf: ({ subProperty: sub, superProperty }) =>
      dataProperties([[sub, superProperty]]),
    EquivalentDataProperties: ({ properties }) => dataProperties(cycle(properties)),
    DisjointDataProperties: ({ properties }) =>
      pairs(properties.map((iri) => kb.dataRole(iri))).map(
        ([left, right]) =>
          (tableau: Tableau) => {
            const value = tableau.value(second);
            tableau.connect(tableau.root(first), left, value, NO_DEPS);
            tableau.connect(tableau.root(first), right, value, NO_DEPS);
          },
      ),
    DataPropertyDomain: ({ property, domain }) => [
      subClass(kb.min(1, kb.dataRole(property), 0), cls(domain)),
    ],
    DataPropertyRange: ({ property, range }) => [
      something(kb.min(1, kb.dataRole(property), kb.not(kb.range(range)))),
    ],
    FunctionalDataProperty: ({ property }) => [
      (tableau: Tableau) => {
        const left = tableau.value(second);
        const right = tableau.value(third);
        [left, right].forEach((value) =>
          tableau.connect(tableau.root(first), kb.dataRole(property), value, NO_DEPS),
        );
        tableau.distinct(left, right, NO_DEPS);
      },
    ],
    DatatypeDefinition: ({ iri, range }) => {
      const named: DataRange = { _tag: 'Datatype', iri };
      return [subRange(named, range), subRange(range, named)];
    },
    HasKey: (key) => [sharedKey(kb, key)],
    SameIndividual: ({ individuals }) =>
      cycle(individuals.map((individual) => kb.individual(individual)))
        .slice(0, -1)
        .map(
          ([left, right]) =>
            (tableau: Tableau) =>
              tableau.distinct(tableau.root(left), tableau.root(right), NO_DEPS),
        ),
    DifferentIndividuals: ({ individuals }) =>
      pairs(individuals.map((individual) => kb.individual(individual))).map(
        ([left, right]) =>
          (tableau: Tableau) =>
            tableau.merge(tableau.root(left), tableau.root(right), NO_DEPS),
      ),
    ClassAssertion: ({ type, individual }) => [isIn(kb.individual(individual), kb.not(cls(type)))],
    ObjectPropertyAssertion: ({ negative, property, subject, object }) => {
      const filler = kb.nominal(kb.individual(object));
      const id = kb.all(role(property), kb.not(filler));
      return [isIn(kb.individual(subject), negative ? kb.not(id) : id)];
    },
    DataPropertyAssertion: ({ negative, property, subject, value }) => {
      if (property.value === owl.topDataProperty.value) return negative ? [() => undefined] : [];
      const id = kb.min(1, kb.dataRole(property), kb.literal(value));
      return [isIn(kb.individual(subject), negative ? id : kb.not(id))];
    },
  });
};

/** Two named individuals that share a key and are not the same. */
const sharedKey = (kb: Knowledge, key: HasKey): Question => {
  const keyed = kb.concept(key.keyed);
  const left = kb.fresh('left', true);
  const right = kb.fresh('right', true);
  const objects = key.objectProperties.map(
    (property, index) => [kb.role(property), kb.fresh(`object ${index}`, true)] as const,
  );
  const values = key.dataProperties.map(
    (property, index) => [kb.dataRole(property), kb.fresh(`value ${index}`)] as const,
  );
  return (tableau) => {
    const nodes = [tableau.root(left), tableau.root(right)];
    nodes.forEach((node) => tableau.add(node, keyed, NO_DEPS));
    objects.forEach(([role, individual]) =>
      nodes.forEach((node) => link(tableau, node, role, tableau.root(individual))),
    );
    values.forEach(([role, individual]) => {
      const value = tableau.value(individual);
      nodes.forEach((node) => tableau.connect(node, role, value, NO_DEPS));
    });
    tableau.distinct(tableau.root(left), tableau.root(right), NO_DEPS);
  };
};

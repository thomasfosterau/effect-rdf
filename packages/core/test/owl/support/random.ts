/** Random small ontologies, and a search of all their small interpretations. */
import * as Option from 'effect/Option';
import type { Axiom, Characteristic } from '../../../src/owl/Axiom.ts';
import type {
  ClassExpression,
  Individual,
  ObjectProperty,
} from '../../../src/owl/ClassExpression.ts';
import type { DataRange } from '../../../src/owl/DataRange.ts';
import * as Ranges from '../../../src/owl/internal/ranges.ts';
import * as Term from '../../../src/Term.ts';
import { owl, rdfs, xsd } from '../../../src/Vocab.ts';
import { individuals as named, type Interpretation } from './interpretation.ts';

const iri = (local: string) => Term.namedNode(`urn:${local}`);

export const classes = ['A', 'B'].map(iri);
export const objectProperties = ['r', 's'].map(iri);
export const dataProperties = ['d', 'e'].map(iri);
const individuals: ReadonlyArray<Individual> = ['a', 'b'].map(iri);
named.push(...individuals);

const literals = [
  Term.literal('1', xsd.integer),
  Term.literal('2', xsd.integer),
  Term.literal('2.0', xsd.decimal),
  Term.literal('x'),
];

/** A generator of numbers from a seed (mulberry32). */
const generator = (seed: number) => {
  let state = seed;
  return (below: number): number => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
};

export interface Features {
  readonly data: boolean;
  /** Chains and transitivity, with which counting is not allowed on the same property. */
  readonly chains: boolean;
}

export const ontology = (seed: number, features: Features): ReadonlyArray<Axiom> => {
  const next = generator(seed);
  const pick = <A>(items: ReadonlyArray<A>): A => {
    const item = items[next(items.length)];
    if (item === undefined) throw new RangeError('nothing to pick');
    return item;
  };
  const individual = () => pick(individuals);
  const property = (): ObjectProperty => ({ iri: pick(objectProperties), inverse: next(3) === 0 });
  // Only `s` is counted when `r` may be implied by a chain.
  const simple = (): ObjectProperty =>
    features.chains
      ? { iri: objectProperties[1] ?? owl.topObjectProperty, inverse: next(3) === 0 }
      : property();
  const range = (depth: number): DataRange => {
    const kind = next(depth > 0 ? 8 : 5);
    if (kind === 0) return { _tag: 'Datatype', iri: xsd.integer };
    if (kind === 1) return { _tag: 'Datatype', iri: pick([xsd.string, rdfs.Literal]) };
    if (kind < 4) return { _tag: 'DataOneOf', values: [pick(literals), pick(literals)] };
    if (kind === 4)
      return {
        _tag: 'DatatypeRestriction',
        datatype: xsd.integer,
        facets: [
          {
            facet: pick([xsd('minInclusive'), xsd('maxExclusive')]),
            value: Term.literal('2', xsd.integer),
          },
        ],
      };
    if (kind === 5) return { _tag: 'DataComplementOf', operand: range(depth - 1) };
    return {
      _tag: kind === 6 ? 'DataUnionOf' : 'DataIntersectionOf',
      operands: [range(depth - 1), range(depth - 1)],
    };
  };
  const cls = (depth: number): ClassExpression => {
    const kind = depth === 0 ? next(5) : next(features.data ? 17 : 13);
    if (kind < 3) return { _tag: 'Class', iri: pick(classes) };
    if (kind === 3) return { _tag: 'Class', iri: pick([owl.Thing, owl.Nothing]) };
    if (kind === 4) return { _tag: 'ObjectOneOf', individuals: [individual()] };
    if (kind === 5) return { _tag: 'ObjectComplementOf', operand: cls(depth - 1) };
    if (kind < 8)
      return {
        _tag: kind === 6 ? 'ObjectIntersectionOf' : 'ObjectUnionOf',
        operands: [cls(depth - 1), cls(depth - 1)],
      };
    if (kind === 8)
      return { _tag: 'ObjectSomeValuesFrom', property: property(), filler: cls(depth - 1) };
    if (kind === 9)
      return { _tag: 'ObjectAllValuesFrom', property: property(), filler: cls(depth - 1) };
    if (kind === 10) return { _tag: 'ObjectHasSelf', property: simple() };
    if (kind < 13)
      return {
        _tag: 'ObjectCardinality',
        bound: pick(['Min', 'Max', 'Exact'] as const),
        cardinality: next(3),
        property: simple(),
        filler: cls(depth - 1),
      };
    if (kind === 13)
      return { _tag: 'DataSomeValuesFrom', property: pick(dataProperties), range: range(1) };
    if (kind === 14)
      return { _tag: 'DataAllValuesFrom', property: pick(dataProperties), range: range(1) };
    return {
      _tag: 'DataCardinality',
      bound: pick(['Min', 'Max', 'Exact'] as const),
      cardinality: next(4),
      property: pick(dataProperties),
      range: range(1),
    };
  };
  const axiom = (): Axiom => {
    const kind = next(features.data ? 24 : 18);
    if (kind < 5) return { _tag: 'SubClassOf', subClass: cls(2), superClass: cls(2) };
    if (kind === 5)
      return {
        _tag: 'EquivalentClasses',
        classes: [{ _tag: 'Class', iri: pick(classes) }, cls(2)],
      };
    if (kind === 6)
      return features.chains && next(2) === 0
        ? {
            _tag: 'SubObjectPropertyOf',
            chain: pick([
              [{ iri: iri('r'), inverse: false }, simple()],
              [simple(), { iri: iri('r'), inverse: false }],
              [simple(), simple()],
            ]),
            superProperty: { iri: iri('r'), inverse: false },
          }
        : {
            _tag: 'SubObjectPropertyOf',
            chain: [features.chains ? simple() : property()],
            superProperty: property(),
          };
    if (kind === 7)
      return features.chains
        ? {
            _tag: 'ObjectPropertyCharacteristic',
            characteristic: 'Transitive',
            property: { iri: iri('r'), inverse: false },
          }
        : { _tag: 'DisjointObjectProperties', properties: [property(), property()] };
    if (kind === 8) {
      const characteristic: Characteristic = pick([
        'Functional',
        'InverseFunctional',
        'Reflexive',
        'Irreflexive',
        'Symmetric',
        'Asymmetric',
      ] as const);
      return { _tag: 'ObjectPropertyCharacteristic', characteristic, property: simple() };
    }
    if (kind === 9) return { _tag: 'ObjectPropertyDomain', property: property(), domain: cls(1) };
    if (kind === 10) return { _tag: 'ObjectPropertyRange', property: property(), range: cls(1) };
    if (kind < 14) return { _tag: 'ClassAssertion', type: cls(2), individual: individual() };
    if (kind < 16)
      return {
        _tag: 'ObjectPropertyAssertion',
        negative: kind === 15,
        property: property(),
        subject: individual(),
        object: individual(),
      };
    if (kind === 16) return { _tag: 'DifferentIndividuals', individuals };
    if (kind === 17)
      return {
        _tag: 'HasKey',
        keyed: cls(1),
        objectProperties: [property()],
        dataProperties: features.data && next(2) === 0 ? [pick(dataProperties)] : [],
      };
    if (kind < 20)
      return {
        _tag: 'DataPropertyAssertion',
        negative: next(4) === 0,
        property: pick(dataProperties),
        subject: individual(),
        value: pick(literals),
      };
    if (kind === 20) return { _tag: 'FunctionalDataProperty', property: pick(dataProperties) };
    if (kind === 21)
      return { _tag: 'DataPropertyRange', property: pick(dataProperties), range: range(1) };
    if (kind === 22)
      return pick([
        { _tag: 'SubDataPropertyOf', subProperty: iri('d'), superProperty: iri('e') },
        { _tag: 'DisjointDataProperties', properties: dataProperties },
      ] as const);
    return { _tag: 'DataPropertyDomain', property: pick(dataProperties), domain: cls(1) };
  };
  return Array.from({ length: 1 + next(7) }, axiom);
};

const values: ReadonlyArray<Ranges.Value> = [
  Term.literal('1', xsd.integer),
  Term.literal('2', xsd.integer),
  Term.literal('x'),
].flatMap((literal) => Option.toArray(Ranges.valueOf(literal)));

/** A model with at most `size` elements, if there is one. */
export const findModel = (
  size: number,
  features: Features,
  accepts: (it: Interpretation) => boolean,
): Option.Option<Interpretation> => {
  const slots = features.data ? dataProperties.length * values.length : 0;
  for (let count = 1; count <= size; count++) {
    const classBits = classes.length * count;
    const roleBits = objectProperties.length * count * count;
    const dataBits = slots * count;
    const names = count ** individuals.length;
    const total = 2 ** (classBits + roleBits + dataBits);
    for (let bits = 0; bits < total; bits++)
      for (let name = 0; name < names; name++) {
        const it: Interpretation = {
          size: count,
          values: features.data ? values : [],
          hasClass: (cls, one) => {
            const at = classes.findIndex((other) => other.value === cls);
            return at >= 0 && ((bits >> (at * count + one)) & 1) === 1;
          },
          related: (role, one, two) => {
            const at = objectProperties.findIndex((other) => other.value === role);
            return at >= 0 && ((bits >> (classBits + (at * count + one) * count + two)) & 1) === 1;
          },
          hasValue: (role, one, value) => {
            const at = dataProperties.findIndex((other) => other.value === role);
            return (
              at >= 0 &&
              ((bits >> (classBits + roleBits + (at * count + one) * values.length + value)) &
                1) ===
                1
            );
          },
          denotes: (individual) => {
            const at = individuals.findIndex((other) => other.key === individual.key);
            return Math.floor(name / count ** at) % count;
          },
        };
        if (accepts(it)) return Option.some(it);
      }
  }
  return Option.none();
};

/**
 * What the variables of a query can stand for: the names of an ontology.
 *
 * @internal
 */
import * as Function from 'effect/Function';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import type * as Dataset from '../../../Dataset.ts';
import type { EntityKind } from '../../../owl/Axiom.ts';
import { mapAxiom, type Visitor } from '../../../owl/internal/entities.ts';
import * as Ranges from '../../../owl/internal/ranges.ts';
import type { Reasoner } from '../../../owl/Reasoner.ts';
import * as Term from '../../../Term.ts';
import { owl, rdfs } from '../../../Vocab.ts';

/**
 * The positions of an axiom that a variable can be in.
 *
 * @internal
 */
export type Position = keyof Visitor;

/**
 * An ontology that is queried, and the graph it was read from.
 *
 * @internal
 */
export interface Queried {
  readonly reasoner: Reasoner;
  /** The graph as stated, all of it in the default graph. */
  readonly stated: Dataset.Dataset;
  /** What a variable in each position can stand for, by key. */
  readonly domains: Readonly<Record<Position, ReadonlyMap<string, Term.GroundTerm>>>;
  readonly kindsOf: (iri: string) => ReadonlySet<EntityKind>;
}

const NO_KINDS: ReadonlySet<EntityKind> = new Set();

const byKey = <A extends Term.GroundTerm>(terms: ReadonlyArray<A>): ReadonlyMap<string, A> =>
  new Map(terms.map((term) => [term.key, term]));

/**
 * @internal
 */
export const queried = (reasoner: Reasoner, stated: Dataset.Dataset): Queried => {
  const { axioms } = reasoner.ontology;
  const { signature } = reasoner;
  const kinds = new Map<string, Set<EntityKind>>();
  const note = (kind: EntityKind, names: ReadonlyArray<Term.NamedNode>): void =>
    names.forEach((name) => {
      const known = kinds.get(name.value);
      if (known === undefined) kinds.set(name.value, new Set([kind]));
      else known.add(kind);
    });
  const datatypes = new Map<string, Term.NamedNode>([[rdfs.Literal.key, rdfs.Literal]]);
  const literals = new Map<string, Term.Literal>();
  axioms.forEach((axiom) => {
    if (Predicate.isTagged(axiom, 'Declaration')) note(axiom.kind, [axiom.iri]);
    mapAxiom(axiom, {
      Class: Function.identity,
      ObjectProperty: Function.identity,
      DataProperty: Function.identity,
      Datatype: (iri) => {
        datatypes.set(iri.key, iri);
        return iri;
      },
      Individual: Function.identity,
      Literal: (literal) => {
        // One literal stands for all that write the same value.
        Option.map(Ranges.valueOf(literal), ({ key }) => {
          if (!literals.has(key)) literals.set(key, literal);
        });
        return literal;
      },
    });
  });
  note('Class', [owl.Thing, owl.Nothing, ...signature.classes]);
  note('ObjectProperty', [
    owl.topObjectProperty,
    owl.bottomObjectProperty,
    ...signature.objectProperties,
  ]);
  note('DataProperty', [owl.topDataProperty, owl.bottomDataProperty, ...signature.dataProperties]);
  note('Datatype', [...datatypes.values()]);
  note('NamedIndividual', signature.individuals.filter(Term.isNamedNode));
  return {
    reasoner,
    stated,
    domains: {
      Class: byKey([...signature.classes, owl.Thing, owl.Nothing]),
      ObjectProperty: byKey(signature.objectProperties),
      DataProperty: byKey(signature.dataProperties),
      Datatype: datatypes,
      Individual: byKey(signature.individuals),
      Literal: byKey([...literals.values()]),
    },
    kindsOf: (iri) => kinds.get(iri) ?? NO_KINDS,
  };
};

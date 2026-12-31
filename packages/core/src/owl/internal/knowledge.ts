/**
 * Compiles axioms to what the tableau works on: numbered concepts in negation
 * normal form, rules that fire on the names in a node's label, and the
 * assertions about individuals.
 *
 * Most class inclusions become rules (absorption), so that they cost nothing
 * where they do not apply and no choice where they do. `∃R.(A ⊓ B) ⊓ C ⊑ D`
 * becomes `A ⊓ B → ∀R⁻.Q` and `Q ⊓ C → D` for a new name `Q`.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Term from '../../Term.ts';
import { owl, rdf, rdfs, xsd } from '../../Vocab.ts';
import type { Axiom, HasKey } from '../Axiom.ts';
import type { Bound, ClassExpression, Individual, ObjectProperty } from '../ClassExpression.ts';
import type { DataRange } from '../DataRange.ts';
import * as Ranges from './ranges.ts';
import * as Roles from './roles.ts';

/**
 * The kinds of concept, as numbers: the tableau looks one up for each concept
 * it adds to a node.
 *
 * @internal
 */
export const Kind = {
  Top: 0,
  Bottom: 1,
  /** A name: a class, or one the compiler made up. */
  Name: 2,
  NotName: 3,
  /** The one element that individual `value` denotes. */
  Nominal: 4,
  NotNominal: 5,
  /** The values in data atom `value`. */
  Data: 6,
  NotData: 7,
  And: 8,
  Or: 9,
  /** What follows along the automaton `role` from state `value` is in `filler`. */
  All: 10,
  /** At least `value` successors by `role` are in `filler`. */
  Min: 11,
  Max: 12,
  Self: 13,
  NotSelf: 14,
  /** Everything there is is in `filler`. */
  Everywhere: 15,
  /** Something there is is in `filler`. */
  Somewhere: 16,
} as const;

/**
 * @internal
 */
export interface Concept {
  readonly kind: number;
  readonly value: number;
  readonly role: number;
  readonly filler: number;
  readonly parts: ReadonlyArray<number>;
}

/**
 * When a node has every concept of `body`, it has `head`.
 *
 * @internal
 */
export interface Rule {
  readonly body: ReadonlyArray<number>;
  readonly head: number;
}

/**
 * @internal
 */
export interface Key {
  readonly keyed: number;
  readonly objects: ReadonlyArray<number>;
  readonly values: ReadonlyArray<number>;
}

/** The concept every element is in. */
export const TOP = 0;
/** The concept nothing is in. */
export const BOTTOM = 1;

const TOP_ROLE = 0;
const BOTTOM_ROLE = 2;
const BOTTOM_DATA = 6;

const NO_PARTS: ReadonlyArray<number> = [];

/**
 * An ontology made ready for reasoning. It grows: a question about a class
 * expression adds the expression's concepts.
 *
 * @internal
 */
export class Knowledge {
  readonly concepts: Array<Concept> = [];
  readonly #ids = new Map<string, number>();
  readonly #complements: Array<number> = [];

  readonly #classes = new Map<string, number>();
  /** The class a name stands for; none for a name the compiler made up. */
  readonly classIris: Array<Option.Option<Term.NamedNode>> = [];
  readonly #individuals = new Map<string, number>();
  /** The individual each number stands for; none for one a question made up. */
  readonly individuals: Array<Option.Option<Individual>> = [];
  /** Whether each individual has a name, as a key requires. */
  readonly isNamed: Array<boolean> = [];
  readonly #fresh = new Map<string, number>();
  readonly #atoms = new Map<string, number>();
  readonly atoms: Array<Ranges.Atom> = [];

  readonly #roles = new Map<string, number>();
  readonly isDataRole: Array<boolean> = [];
  roles: Roles.RoleBox = Roles.make(0, []);
  readonly #automata = new Map<number, number>();
  readonly automata: Array<Roles.Automaton> = [];

  readonly rules: Array<Rule> = [];
  /** The rules a concept is in the body of. */
  readonly rulesOf = new Map<number, Array<Rule>>();
  /** What every individual is in. */
  readonly globals: Array<number> = [];
  /** The fillers of `Max` concepts, which decide what is counted. */
  readonly counted = new Set<number>();
  readonly keys: Array<Key> = [];
  /** The class each defined name is equivalent to. */
  readonly definitions = new Map<number, number>();

  readonly assertions: Array<readonly [individual: number, concept: number]> = [];
  readonly links: Array<readonly [subject: number, role: number, object: number]> = [];
  readonly same: Array<readonly [number, number]> = [];
  readonly different: Array<ReadonlyArray<number>> = [];
  /** The roles that share no pair with a role. */
  readonly disjoint = new Map<number, Array<number>>();

  readonly #datatypes = new Map<string, DataRange>();
  readonly #defining = new Set<string>();
  /** What is wrong with the ontology, or with the expressions asked about. */
  readonly problems: Array<string> = [];

  constructor(axioms: ReadonlyArray<Axiom>) {
    this.#intern('⊤', { kind: Kind.Top, value: 0, role: 0, filler: 0, parts: NO_PARTS });
    this.#intern('⊥', { kind: Kind.Bottom, value: 0, role: 0, filler: 0, parts: NO_PARTS });
    this.#complements[TOP] = BOTTOM;
    this.#complements[BOTTOM] = TOP;
    this.#newRole(`o${owl.topObjectProperty.value}`, false);
    this.#newRole(`o${owl.bottomObjectProperty.value}`, false);
    this.#newRole(`d${owl.topDataProperty.value}`, true);
    this.#newRole(`d${owl.bottomDataProperty.value}`, true);
    this.#compile(axioms);
  }

  #problem(message: string): void {
    this.problems.push(message);
  }

  // ---------------------------------------------------------------------------
  // Names
  // ---------------------------------------------------------------------------

  #newRole(key: string, isData: boolean): number {
    const role = this.#roles.size * 2;
    this.#roles.set(key, role);
    this.isDataRole.push(isData, isData);
    return role;
  }

  /** The number of a role before equivalent ones are merged. */
  #rawRole(property: ObjectProperty): number {
    const key = `o${property.iri.value}`;
    const role = this.#roles.get(key) ?? this.#newRole(key, false);
    return property.inverse ? role ^ 1 : role;
  }

  #rawDataRole(iri: Term.NamedNode): number {
    const key = `d${iri.value}`;
    return this.#roles.get(key) ?? this.#newRole(key, true);
  }

  role(property: ObjectProperty): number {
    return this.roles.representative(this.#rawRole(property));
  }

  dataRole(iri: Term.NamedNode): number {
    return this.roles.representative(this.#rawDataRole(iri));
  }

  /** Whether a role relates everything to everything. */
  isUniversal(role: number): boolean {
    return role === this.roles.representative(TOP_ROLE);
  }

  individual(term: Individual): number {
    const known = this.#individuals.get(term.key);
    if (known !== undefined) return known;
    const index = this.individuals.length;
    this.#individuals.set(term.key, index);
    this.individuals.push(Option.some(term));
    this.isNamed.push(Term.isNamedNode(term));
    return index;
  }

  /** An individual, or a value, of a question: the same one for the same `key`. */
  fresh(key: string, isNamed = false): number {
    const known = this.#fresh.get(key);
    if (known !== undefined) return known;
    const index = this.individuals.length;
    this.#fresh.set(key, index);
    this.individuals.push(Option.none());
    this.isNamed.push(isNamed);
    return index;
  }

  #newName(iri: Option.Option<Term.NamedNode>): number {
    const index = this.classIris.length;
    this.classIris.push(iri);
    return this.#leaf(Kind.Name, index);
  }

  className(iri: Term.NamedNode): number {
    if (iri.value === owl.Thing.value || iri.value === rdfs.Resource.value) return TOP;
    if (iri.value === owl.Nothing.value) return BOTTOM;
    const known = this.#classes.get(iri.value);
    if (known !== undefined) return known;
    const id = this.#newName(Option.some(iri));
    this.#classes.set(iri.value, id);
    return id;
  }

  // ---------------------------------------------------------------------------
  // Concepts
  // ---------------------------------------------------------------------------

  #intern(key: string, concept: Concept): number {
    const known = this.#ids.get(key);
    if (known !== undefined) return known;
    const id = this.concepts.length;
    this.#ids.set(key, id);
    this.concepts.push(concept);
    this.#complements.push(-1);
    return id;
  }

  #leaf(kind: number, value: number): number {
    return this.#intern(`${kind} ${value}`, { kind, value, role: 0, filler: 0, parts: NO_PARTS });
  }

  get(id: number): Concept {
    return this.concepts[id] ?? { kind: Kind.Top, value: 0, role: 0, filler: 0, parts: NO_PARTS };
  }

  /** The complement of a concept if it has been made, or -1. */
  knownComplement(id: number): number {
    return this.#complements[id] ?? -1;
  }

  not(id: number): number {
    const known = this.knownComplement(id);
    if (known >= 0) return known;
    const complement = this.#complement(this.get(id));
    this.#complements[id] = complement;
    if (this.knownComplement(complement) < 0) this.#complements[complement] = id;
    return complement;
  }

  #complement(concept: Concept): number {
    const { kind, value, role } = concept;
    if (kind >= Kind.Name && kind <= Kind.NotData) return this.#leaf(kind ^ 1, value);
    if (kind === Kind.Self) return this.#withRole(Kind.NotSelf, 0, role, 0);
    if (kind === Kind.NotSelf) return this.#withRole(Kind.Self, 0, role, 0);
    return this.#dual(concept);
  }

  /** The complement of a concept made of others, by De Morgan's laws. */
  #dual({ kind, value, role, filler, parts }: Concept): number {
    if (kind === Kind.And) return this.or(parts.map((part) => this.not(part)));
    if (kind === Kind.Or) return this.and(parts.map((part) => this.not(part)));
    if (kind === Kind.All) return this.min(1, this.automata[role]?.role ?? 0, this.not(filler));
    if (kind === Kind.Min) return this.max(value - 1, role, filler);
    if (kind === Kind.Max) return this.min(value + 1, role, filler);
    return kind === Kind.Everywhere
      ? this.somewhere(this.not(filler))
      : this.everywhere(this.not(filler));
  }

  #withRole(kind: number, value: number, role: number, filler: number): number {
    return this.#intern(`${kind} ${value} ${role} ${filler}`, {
      kind,
      value,
      role,
      filler,
      parts: NO_PARTS,
    });
  }

  #junction(kind: number, neutral: number, ids: ReadonlyArray<number>): number {
    const parts = Array.dedupe(
      ids.flatMap((id) => {
        const concept = this.get(id);
        return concept.kind === kind ? concept.parts : [id];
      }),
    ).filter((id) => id !== neutral);
    const absorbing = neutral === TOP ? BOTTOM : TOP;
    const [first] = parts;
    if (first === undefined) return neutral;
    if (parts.length === 1) return first;
    if (
      parts.includes(absorbing) ||
      parts.some((id) => {
        const complement = this.knownComplement(id);
        return complement >= 0 && parts.includes(complement);
      })
    )
      return absorbing;
    return this.#intern(`${kind} ${parts.join(' ')}`, {
      kind,
      value: 0,
      role: 0,
      filler: 0,
      parts,
    });
  }

  and(ids: ReadonlyArray<number>): number {
    return this.#junction(Kind.And, TOP, ids);
  }

  or(ids: ReadonlyArray<number>): number {
    return this.#junction(Kind.Or, BOTTOM, ids);
  }

  everywhere(filler: number): number {
    return filler === TOP || filler === BOTTOM
      ? filler
      : this.#withRole(Kind.Everywhere, 0, 0, filler);
  }

  somewhere(filler: number): number {
    return filler === TOP || filler === BOTTOM
      ? filler
      : this.#withRole(Kind.Somewhere, 0, 0, filler);
  }

  #automaton(role: number): number {
    const known = this.#automata.get(role);
    if (known !== undefined) return known;
    const automaton = this.roles.automaton(role);
    if (Predicate.isString(automaton)) this.#problem(automaton);
    const index = this.automata.length;
    this.automata.push(
      Predicate.isString(automaton) ? { role, moves: [[]], final: [false] } : automaton,
    );
    this.#automata.set(role, index);
    return index;
  }

  all(role: number, filler: number): number {
    if (filler === TOP) return TOP;
    if (this.isUniversal(role)) return this.everywhere(filler);
    return this.#withRole(Kind.All, 0, this.#automaton(role), filler);
  }

  /** What is left to hold once a universal has followed an edge into `state`. */
  allFrom(automaton: number, state: number, filler: number): number {
    const holds = this.automata[automaton]?.final[state] === true;
    const goesOn = Array.isReadonlyArrayNonEmpty(this.automata[automaton]?.moves[state] ?? []);
    const rest = goesOn ? this.#withRole(Kind.All, state, automaton, filler) : TOP;
    return holds ? this.and([filler, rest]) : rest;
  }

  #requireSimple(role: number, what: string): void {
    if (!this.roles.isSimple(role) || this.isUniversal(role))
      this.#problem(
        `${what} uses a property that a property chain, transitivity or owl:topObjectProperty implies, which OWL 2 DL forbids`,
      );
  }

  min(count: number, role: number, filler: number): number {
    if (count <= 0) return TOP;
    if (filler === BOTTOM || role === this.roles.representative(BOTTOM_ROLE)) return BOTTOM;
    if (count === 1)
      return this.isUniversal(role)
        ? this.somewhere(filler)
        : this.#withRole(Kind.Min, 1, role, filler);
    this.#requireSimple(role, 'A cardinality');
    return this.#withRole(Kind.Min, count, role, filler);
  }

  max(count: number, role: number, filler: number): number {
    if (filler === BOTTOM) return TOP;
    if (count <= 0) return this.all(role, this.not(filler));
    this.#requireSimple(role, 'A cardinality');
    if (filler !== TOP) {
      this.counted.add(filler);
      this.counted.add(this.not(filler));
    }
    return this.#withRole(Kind.Max, count, role, filler);
  }

  nominal(individual: number): number {
    return this.#leaf(Kind.Nominal, individual);
  }

  #self(role: number): number {
    this.#requireSimple(role, 'A self restriction');
    return this.#withRole(Kind.Self, 0, role, 0);
  }

  #bounded(bound: Bound, count: number, role: number, filler: number): number {
    if (bound === 'Min') return this.min(count, role, filler);
    if (bound === 'Max') return this.max(count, role, filler);
    return this.and([this.min(count, role, filler), this.max(count, role, filler)]);
  }

  #restrictedDataRole(iri: Term.NamedNode): number {
    if (iri.value === owl.topDataProperty.value)
      this.#problem('OWL 2 DL allows owl:topDataProperty only as a super-property');
    return this.dataRole(iri);
  }

  concept(expression: ClassExpression): number {
    const each = (operands: ReadonlyArray<ClassExpression>) =>
      operands.map((operand) => this.concept(operand));
    return Match.valueTags(expression, {
      Class: ({ iri }) => this.className(iri),
      ObjectIntersectionOf: ({ operands }) => this.and(each(operands)),
      ObjectUnionOf: ({ operands }) => this.or(each(operands)),
      ObjectComplementOf: ({ operand }) => this.not(this.concept(operand)),
      ObjectOneOf: ({ individuals }) =>
        this.or(individuals.map((individual) => this.nominal(this.individual(individual)))),
      ObjectSomeValuesFrom: ({ property, filler }) =>
        this.min(1, this.role(property), this.concept(filler)),
      ObjectAllValuesFrom: ({ property, filler }) =>
        this.all(this.role(property), this.concept(filler)),
      ObjectHasValue: ({ property, individual }) =>
        this.min(1, this.role(property), this.nominal(this.individual(individual))),
      ObjectHasSelf: ({ property }) => this.#self(this.role(property)),
      ObjectCardinality: ({ bound, cardinality, property, filler }) =>
        this.#bounded(bound, cardinality, this.role(property), this.concept(filler)),
      DataSomeValuesFrom: ({ property, range }) =>
        this.min(1, this.#restrictedDataRole(property), this.range(range)),
      DataAllValuesFrom: ({ property, range }) =>
        this.all(this.#restrictedDataRole(property), this.range(range)),
      DataHasValue: ({ property, value }) =>
        this.min(1, this.#restrictedDataRole(property), this.literal(value)),
      DataCardinality: ({ bound, cardinality, property, range }) =>
        this.#bounded(bound, cardinality, this.#restrictedDataRole(property), this.range(range)),
    });
  }

  // ---------------------------------------------------------------------------
  // Data ranges
  // ---------------------------------------------------------------------------

  #atom(key: string, atom: () => Ranges.Atom): number {
    const known = this.#atoms.get(key);
    if (known !== undefined) return this.#leaf(Kind.Data, known);
    const index = this.atoms.length;
    this.#atoms.set(key, index);
    this.atoms.push(atom());
    return this.#leaf(Kind.Data, index);
  }

  /** The range that holds just these literals' values; an ill-typed literal has none. */
  #oneOf(literals: ReadonlyArray<Term.Literal>): number {
    const values = new Map(
      Array.getSomes(literals.map(Ranges.valueOf)).map((value) => [value.key, value] as const),
    );
    if (values.size === 0) return BOTTOM;
    const keys = Array.sort(values.keys(), Order.String);
    return this.#atom(`= ${keys.join('\n')}`, () => ({ _tag: 'OneOf', values }));
  }

  literal(literal: Term.Literal): number {
    return this.#oneOf([literal]);
  }

  #datatype(iri: Term.NamedNode, facets: ReadonlyArray<Ranges.FacetValue>): number {
    const datatype = iri.value;
    if (datatype === rdf.PlainLiteral.value)
      return this.or([xsd.string, rdf.langString].map((part) => this.#datatype(part, facets)));
    facets
      .filter((facet) => !Ranges.allowsFacet(datatype, facet))
      .forEach((facet) =>
        this.#problem(
          `The facet ${facet.name} with value ${facet.value.literal.key} can't restrict ${datatype}`,
        ),
      );
    const key = facets.map(({ name, value }) => `${name} ${value.key}`).join('\n');
    return this.#atom(`: ${datatype}\n${key}`, () => ({ _tag: 'Type', datatype, facets }));
  }

  range(range: DataRange): number {
    return Match.valueTags(range, {
      Datatype: ({ iri }) => {
        if (iri.value === rdfs.Literal.value) return TOP;
        const definition = this.#datatypes.get(iri.value);
        if (definition === undefined) return this.#datatype(iri, []);
        if (this.#defining.has(iri.value)) {
          this.#problem(`The datatype ${iri.value} is defined in terms of itself`);
          return TOP;
        }
        this.#defining.add(iri.value);
        const id = this.range(definition);
        this.#defining.delete(iri.value);
        return id;
      },
      DataIntersectionOf: ({ operands }) =>
        this.and(operands.map((operand) => this.range(operand))),
      DataUnionOf: ({ operands }) => this.or(operands.map((operand) => this.range(operand))),
      DataComplementOf: ({ operand }) => this.not(this.range(operand)),
      DataOneOf: ({ values }) => this.#oneOf(values),
      DatatypeRestriction: ({ datatype, facets }) => {
        const values = facets.flatMap(({ facet, value }) =>
          Option.match(Ranges.valueOf(value), {
            onNone: () => {
              this.#problem(`The facet value ${value.key} is ill-typed`);
              return [];
            },
            onSome: (known) => [
              { name: facet.value.slice(facet.value.indexOf('#') + 1), value: known },
            ],
          }),
        );
        return this.#datatype(datatype, values);
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Axioms
  // ---------------------------------------------------------------------------

  #compile(axioms: ReadonlyArray<Axiom>): void {
    this.#compileRoles(axioms);
    axioms.forEach((axiom) => {
      if (!Predicate.isTagged(axiom, 'DatatypeDefinition')) return;
      const known = this.#datatypes.get(axiom.iri.value);
      if (known !== undefined)
        this.#problem(`The datatype ${axiom.iri.value} has more than one definition`);
      this.#datatypes.set(axiom.iri.value, axiom.range);
    });
    const inclusions: Array<readonly [sub: number, sup: number]> = [];
    const equivalences: Array<readonly [name: number, concept: number]> = [];
    const include = (sub: number, sup: number): void => {
      inclusions.push([sub, sup]);
    };
    axioms.forEach((axiom) => this.#compileAxiom(axiom, include, equivalences));
    this.#compileInclusions(inclusions, equivalences);
  }

  #compileRoles(axioms: ReadonlyArray<Axiom>): void {
    const inclusions: Array<Roles.Inclusion> = [];
    const imply = (sub: number, sup: number): void => {
      inclusions.push({ chain: [sub], sup });
    };
    const equate = (roles: ReadonlyArray<number>): void => {
      const [first] = roles;
      if (first !== undefined)
        roles.slice(1).forEach((role) => {
          imply(first, role);
          imply(role, first);
        });
    };
    axioms.forEach((axiom) =>
      Match.value(axiom).pipe(
        Match.tag('SubObjectPropertyOf', ({ chain, superProperty }) => {
          const roles = chain.map((property) => this.#rawRole(property));
          // Everything implies the top role already, and stating it would make every chain complex.
          if (superProperty.iri.value !== owl.topObjectProperty.value)
            inclusions.push({ chain: roles, sup: this.#rawRole(superProperty) });
        }),
        Match.tag('EquivalentObjectProperties', ({ properties }) =>
          equate(properties.map((property) => this.#rawRole(property))),
        ),
        Match.tag('InverseObjectProperties', ({ first, second }) =>
          equate([this.#rawRole(first), this.#rawRole(second) ^ 1]),
        ),
        Match.tag('ObjectPropertyCharacteristic', ({ characteristic, property }) => {
          const role = this.#rawRole(property);
          if (characteristic === 'Symmetric') imply(role, role ^ 1);
          if (characteristic === 'Transitive') inclusions.push({ chain: [role, role], sup: role });
        }),
        Match.tag('SubDataPropertyOf', ({ subProperty, superProperty }) => {
          if (superProperty.value !== owl.topDataProperty.value)
            imply(this.#rawDataRole(subProperty), this.#rawDataRole(superProperty));
        }),
        Match.tag('EquivalentDataProperties', ({ properties }) =>
          equate(properties.map((property) => this.#rawDataRole(property))),
        ),
        Match.orElse(() => undefined),
      ),
    );
    // Both are their own inverses.
    imply(TOP_ROLE, TOP_ROLE ^ 1);
    imply(BOTTOM_ROLE, BOTTOM_ROLE ^ 1);
    // A role that relates everything is the top role.
    const above = new Set([TOP_ROLE]);
    above.forEach((role) =>
      inclusions.forEach(({ chain, sup }) => {
        if (chain.length === 1 && (chain[0] === role || chain[0] === (role ^ 1))) above.add(sup);
      }),
    );
    above.forEach((role) => imply(role, TOP_ROLE));
    this.roles = Roles.make(this.#roles.size * 2, inclusions);
  }

  #compileAxiom(
    axiom: Axiom,
    include: (sub: number, sup: number) => void,
    equivalences: Array<readonly [number, number]>,
  ): void {
    const equate = (classes: ReadonlyArray<number>): void => {
      const [first] = classes;
      if (first === undefined) return;
      classes.slice(1).forEach((other) => {
        const [name, concept] =
          this.get(first).kind === Kind.Name && this.get(other).kind !== Kind.Name
            ? [first, other]
            : [other, first];
        if (this.get(name).kind === Kind.Name && this.get(concept).kind !== Kind.Name)
          equivalences.push([name, concept]);
        else {
          include(name, concept);
          include(concept, name);
        }
      });
    };
    const disjoint = (classes: ReadonlyArray<number>): void =>
      classes.forEach((left, index) =>
        classes.slice(index + 1).forEach((right) => include(this.and([left, right]), BOTTOM)),
      );
    const disjointRoles = (roles: ReadonlyArray<number>): void =>
      roles.forEach((left, index) =>
        roles.slice(index + 1).forEach((right) => this.#disjointRoles(left, right)),
      );
    Match.valueTags(axiom, {
      Declaration: ({ kind, iri }) => {
        if (kind === 'NamedIndividual') this.individual(iri);
        if (kind === 'Class') this.className(iri);
      },
      SubClassOf: ({ subClass, superClass }) =>
        include(this.concept(subClass), this.concept(superClass)),
      EquivalentClasses: ({ classes }) => equate(classes.map((cls) => this.concept(cls))),
      DisjointClasses: ({ classes }) => disjoint(classes.map((cls) => this.concept(cls))),
      DisjointUnion: ({ iri, classes }) => {
        const parts = classes.map((cls) => this.concept(cls));
        equate([this.className(iri), this.or(parts)]);
        disjoint(parts);
      },
      SubObjectPropertyOf: () => undefined,
      EquivalentObjectProperties: () => undefined,
      InverseObjectProperties: () => undefined,
      SubDataPropertyOf: () => undefined,
      EquivalentDataProperties: () => undefined,
      DatatypeDefinition: () => undefined,
      DisjointObjectProperties: ({ properties }) =>
        disjointRoles(properties.map((property) => this.role(property))),
      DisjointDataProperties: ({ properties }) =>
        disjointRoles(properties.map((property) => this.dataRole(property))),
      ObjectPropertyDomain: ({ property, domain }) =>
        include(this.min(1, this.role(property), TOP), this.concept(domain)),
      ObjectPropertyRange: ({ property, range }) =>
        include(TOP, this.all(this.role(property), this.concept(range))),
      ObjectPropertyCharacteristic: ({ characteristic, property }) => {
        const role = this.role(property);
        if (characteristic === 'Functional') include(TOP, this.max(1, role, TOP));
        if (characteristic === 'InverseFunctional')
          include(TOP, this.max(1, this.roles.inverse(role), TOP));
        if (characteristic === 'Irreflexive') include(TOP, this.not(this.#self(role)));
        if (characteristic === 'Asymmetric') this.#disjointRoles(role, this.roles.inverse(role));
        if (characteristic === 'Reflexive' && !this.isUniversal(role))
          include(TOP, this.#withRole(Kind.Self, 0, role, 0));
      },
      DataPropertyDomain: ({ property, domain }) =>
        include(this.min(1, this.#restrictedDataRole(property), TOP), this.concept(domain)),
      DataPropertyRange: ({ property, range }) =>
        include(TOP, this.all(this.#restrictedDataRole(property), this.range(range))),
      FunctionalDataProperty: ({ property }) =>
        include(TOP, this.max(1, this.#restrictedDataRole(property), TOP)),
      HasKey: (key) => this.#key(key),
      SameIndividual: ({ individuals }) => {
        const [first, ...rest] = individuals.map((individual) => this.individual(individual));
        if (first !== undefined) rest.forEach((other) => this.same.push([first, other]));
      },
      DifferentIndividuals: ({ individuals }) => {
        this.different.push(individuals.map((individual) => this.individual(individual)));
      },
      ClassAssertion: ({ type, individual }) => {
        this.assertions.push([this.individual(individual), this.concept(type)]);
      },
      ObjectPropertyAssertion: ({ negative, property, subject, object }) =>
        this.#link(negative, this.role(property), this.individual(subject), object),
      DataPropertyAssertion: ({ negative, property, subject, value }) => {
        const id = this.min(1, this.#restrictedDataRole(property), this.literal(value));
        this.assertions.push([this.individual(subject), negative ? this.not(id) : id]);
      },
    });
  }

  #link(negative: boolean, role: number, subject: number, object: Individual): void {
    const target = this.individual(object);
    if (negative) this.assertions.push([subject, this.all(role, this.not(this.nominal(target)))]);
    else if (!this.isUniversal(role)) this.links.push([subject, role, target]);
  }

  #disjointRoles(left: number, right: number): void {
    if (!this.isDataRole[left]) {
      this.#requireSimple(left, 'A disjointness axiom');
      this.#requireSimple(right, 'A disjointness axiom');
    }
    const add = (from: number, to: number): void => {
      const known = this.disjoint.get(from);
      if (known === undefined) this.disjoint.set(from, [to]);
      else known.push(to);
    };
    add(left, right);
    add(right, left);
    add(this.roles.inverse(left), this.roles.inverse(right));
    add(this.roles.inverse(right), this.roles.inverse(left));
  }

  #key({ keyed, objectProperties, dataProperties }: HasKey): void {
    this.keys.push({
      keyed: this.concept(keyed),
      objects: objectProperties.map((property) => this.role(property)),
      values: dataProperties.map((property) => this.dataRole(property)),
    });
  }

  // ---------------------------------------------------------------------------
  // Inclusions
  // ---------------------------------------------------------------------------

  /** The names in a concept, wherever they are. */
  #namesIn(id: number): ReadonlySet<number> {
    const names = new Set<number>();
    const seen = new Set([id]);
    seen.forEach((reached) => {
      const { kind, value, filler, parts } = this.get(reached);
      if (kind === Kind.Name) names.add(reached);
      else if (kind === Kind.NotName) names.add(this.#leaf(Kind.Name, value));
      parts.forEach((part) => seen.add(part));
      if (kind >= Kind.All) seen.add(filler);
    });
    return names;
  }

  /**
   * Chooses the names to define. A name with one equivalence, and no other
   * axiom about its instances, can stand for its definition, unless the
   * definition leads back to it. That is only worth it when the definition
   * can't be turned into rules.
   */
  #define(
    inclusions: ReadonlyArray<readonly [number, number]>,
    equivalences: ReadonlyArray<readonly [number, number]>,
  ): void {
    const counts = new Map<number, number>();
    equivalences.forEach(([name]) => counts.set(name, (counts.get(name) ?? 0) + 1));
    inclusions.forEach(([sub]) => counts.set(sub, 2));
    equivalences.forEach(([name, concept]) => {
      if (counts.get(name) !== 1 || this.#absorbs(this.not(concept))) return;
      const reached = new Set(this.#namesIn(concept));
      reached.forEach((other) => {
        const definition = this.definitions.get(other);
        if (definition !== undefined)
          this.#namesIn(definition).forEach((next) => reached.add(next));
      });
      if (!reached.has(name)) this.definitions.set(name, concept);
    });
  }

  #compileInclusions(
    inclusions: ReadonlyArray<readonly [number, number]>,
    equivalences: ReadonlyArray<readonly [number, number]>,
  ): void {
    this.#define(inclusions, equivalences);
    this.definitions.forEach((concept, name) => {
      this.#rule([name], concept);
      this.#rule([this.not(name)], this.not(concept));
    });
    const include = (sub: number, sup: number): void => this.#absorb([this.not(sub), sup]);
    inclusions.forEach(([sub, sup]) => include(sub, sup));
    equivalences.forEach(([name, concept]) => {
      if (this.definitions.get(name) === concept) return;
      include(name, concept);
      include(concept, name);
    });
    const bottom = this.roles.representative(BOTTOM_ROLE);
    const bottomData = this.roles.representative(BOTTOM_DATA);
    this.globals.push(this.all(bottom, BOTTOM), this.all(bottomData, BOTTOM));
  }

  #rule(body: ReadonlyArray<number>, head: number): void {
    if (head === TOP) return;
    if (Array.isReadonlyArrayEmpty(body)) {
      this.globals.push(head);
      return;
    }
    const rule = { body: Array.dedupe(body), head };
    this.rules.push(rule);
    rule.body.forEach((id) => {
      const known = this.rulesOf.get(id);
      if (known === undefined) this.rulesOf.set(id, [rule]);
      else known.push(rule);
    });
  }

  #disjuncts(id: number): ReadonlyArray<number> {
    const { kind, parts } = this.get(id);
    return kind === Kind.Or ? parts : id === BOTTOM ? [] : [id];
  }

  /** Whether a disjunct can move into the body of a rule. */
  #absorbs(id: number): boolean {
    const { kind, parts } = this.get(id);
    if (kind === Kind.NotName) return !this.definitions.has(this.not(id));
    if (kind === Kind.NotNominal) return true;
    if (kind === Kind.And) return parts.every((part) => this.#absorbs(part));
    if (kind === Kind.Or) return parts.some((part) => this.#absorbs(part));
    return kind === Kind.All && this.#absorbsAll(id);
  }

  #absorbsAll(id: number): boolean {
    const { value, role, filler } = this.get(id);
    if (value !== 0) return false;
    const isData = this.isDataRole[this.automata[role]?.role ?? 0] === true;
    return isData || filler === BOTTOM || this.#absorbs(filler);
  }

  /** States that everything is in one of the concepts. */
  #absorb(ids: ReadonlyArray<number>): void {
    const union = this.or(ids);
    if (union === TOP) return;
    const { kind, parts } = this.get(union);
    if (kind === Kind.And) parts.forEach((part) => this.#absorb([part]));
    else this.#absorbUnion(union);
  }

  #absorbUnion(union: number): void {
    const disjuncts = this.#disjuncts(union);
    const head = disjuncts.filter((id) => !this.#absorbs(id));
    const steps = disjuncts.filter((id) => this.#absorbs(id));
    const isLeaf = (id: number): boolean => {
      const { kind } = this.get(id);
      return kind === Kind.NotName || kind === Kind.NotNominal;
    };
    const leaves = steps.filter(isLeaf);
    const compound = steps.filter((id) => !isLeaf(id));
    if (disjuncts.length === 1 && Array.isReadonlyArrayEmpty(leaves)) {
      this.#rule([], union);
      return;
    }
    const [only, ...others] = compound;
    const isAlone = Array.isReadonlyArrayEmpty(leaves) && Array.isReadonlyArrayEmpty(others);
    if (only !== undefined && isAlone && head.length <= 1 && this.get(only).kind === Kind.All) {
      this.#backwards(only, this.or(head));
      return;
    }
    const names = compound.map((id) => this.#nameFor(id));
    this.#rule([...leaves.map((id) => this.not(id)), ...names], this.or(head));
  }

  /** A new name, for what is not in an absorbed disjunct. */
  #nameFor(id: number): number {
    const name = this.#newName(Option.none());
    const { kind, parts } = this.get(id);
    if (kind === Kind.And) parts.forEach((part) => this.#absorb([part, name]));
    else this.#backwards(id, name);
    return name;
  }

  /** States `∀R.F ⊔ C` as `F ⊔ ∀R⁻.C`. */
  #backwards(id: number, otherwise: number): void {
    const { role, filler } = this.get(id);
    const forward = this.automata[role]?.role ?? 0;
    const back = this.all(this.roles.inverse(forward), otherwise);
    // Values are only reached from what has them, so there the axiom goes on the way.
    if (this.isDataRole[forward] === true)
      this.#rule([], this.all(forward, this.or([filler, back])));
    else this.#absorb([filler, back]);
  }
}

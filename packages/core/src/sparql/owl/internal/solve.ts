/**
 * Finds the solutions of conditions on an ontology.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Dataset from '../../../Dataset.ts';
import { Axiom } from '../../../owl/Axiom.ts';
import {
  ClassExpression,
  type Individual,
  inverse,
  type ObjectProperty,
} from '../../../owl/ClassExpression.ts';
import { mapAxiom } from '../../../owl/internal/entities.ts';
import type { QuestionError } from '../../../owl/Reasoner.ts';
import * as Term from '../../../Term.ts';
import { owl, rdf } from '../../../Vocab.ts';
import type * as Ast from '../../Ast.ts';
import { Bindings } from '../../Bindings.ts';
import { bindQuad, ground, groundPattern } from '../../internal/patterns.ts';
import * as StringMap from '../../internal/stringMap.ts';
import type { Position, Queried } from './names.ts';
import {
  assertion,
  type Condition,
  conditionsOf,
  variableOf,
  variablesOf,
  variablesOfCondition,
} from './query.ts';

type Answer<A> = Effect.Effect<ReadonlyArray<A>, QuestionError>;

/** What a variable can be, and whether being one of these is all that is asked of it. */
interface Step {
  readonly name: string;
  readonly values: Answer<Term.GroundTerm>;
  readonly isExact: boolean;
}

const THING = ClassExpression.Class({ iri: owl.Thing });

const bind = (bindings: Bindings, name: string, term: Term.GroundTerm): Bindings => {
  const map = StringMap.copy(bindings.map);
  map.set(name, term);
  return new Bindings(map);
};

const isGround = (term: Term.Term): boolean => Option.isNone(variableOf(term));

const isGroundClass = (type: ClassExpression): boolean =>
  !variablesOf(Axiom.SubClassOf({ subClass: type, superClass: THING })).some(() => true);

/** The variable that a class expression is, if it is no more than that. */
const classVariable = (type: ClassExpression): Option.Option<string> =>
  Predicate.isTagged(type, 'Class') ? variableOf(type.iri) : Option.none();

/** The terms in both lists. */
const both = <A extends Term.Term>(left: ReadonlyArray<A>, right: ReadonlyArray<A>) => {
  const keys = new Set(right.map((term) => term.key));
  return left.filter((term) => keys.has(term.key));
};

const distinct = (all: ReadonlyArray<Bindings>): ReadonlyArray<Bindings> => [
  ...new Map(all.map((bindings) => [bindings.key, bindings])).values(),
];

const forEachFlat = <A, B>(items: ReadonlyArray<A>, answer: (item: A) => Answer<B>): Answer<B> =>
  Effect.map(Effect.forEach(items, answer, { concurrency: 1 }), Array.flatten);

/** Answers one basic graph pattern. */
class Solver {
  readonly queried: Queried;
  /** Answers already given, which the joined solutions ask for again and again. */
  readonly known = MutableHashMap.empty<unknown, ReadonlyArray<Term.GroundTerm>>();
  readonly holds = MutableHashMap.empty<Axiom, boolean>();

  constructor(queried: Queried) {
    this.queried = queried;
  }

  domain(position: Position): Answer<Term.GroundTerm> {
    return Effect.succeed([...this.queried.domains[position].values()]);
  }

  /** Asks a question once. It is known by what it asks and of what. */
  remember(
    question: string,
    of: ReadonlyArray<ClassExpression | ObjectProperty | Term.GroundTerm>,
    answer: Answer<Term.GroundTerm>,
  ): Answer<Term.GroundTerm> {
    return Effect.suspend(() => {
      const key = [question, ...of];
      return Option.match(MutableHashMap.get(this.known, key), {
        onNone: () =>
          Effect.tap(answer, (terms) =>
            Effect.sync(() => MutableHashMap.set(this.known, key, terms)),
          ),
        onSome: Effect.succeed,
      });
    });
  }

  instances(type: ClassExpression): Answer<Term.GroundTerm> {
    return this.remember('instances', [type], this.queried.reasoner.instances(type));
  }

  superClasses(type: ClassExpression): Answer<Term.GroundTerm> {
    return this.remember('superClasses', [type], this.queried.reasoner.superClasses(type));
  }

  subClasses(type: ClassExpression): Answer<Term.GroundTerm> {
    return this.remember('subClasses', [type], this.queried.reasoner.subClasses(type));
  }

  entails(axiom: Axiom): Effect.Effect<boolean, QuestionError> {
    return Effect.suspend(() =>
      Option.match(MutableHashMap.get(this.holds, axiom), {
        onNone: () =>
          Effect.tap(this.queried.reasoner.entails(axiom), (holds) =>
            Effect.sync(() => MutableHashMap.set(this.holds, axiom, holds)),
          ),
        onSome: Effect.succeed,
      }),
    );
  }

  /** Puts what is bound in the place of variables; `None` if it can't be in such a place. */
  ground(axiom: Axiom, bindings: Bindings): Option.Option<Axiom> {
    let fits = true;
    const replace =
      <A extends Term.Term>(position: Position, is: (term: Term.Term) => term is A) =>
      (term: A): A => {
        const value = Option.flatMapNullishOr(variableOf(term), (name) => bindings.map.get(name));
        if (Option.isNone(value)) return term;
        // Any literal can be asked about, though only those of the ontology are looked for.
        if (
          is(value.value) &&
          (position === 'Literal' || this.queried.domains[position].has(value.value.key))
        )
          return value.value;
        fits = false;
        return term;
      };
    const grounded = mapAxiom(axiom, {
      Class: replace('Class', Term.isNamedNode),
      ObjectProperty: replace('ObjectProperty', Term.isNamedNode),
      DataProperty: replace('DataProperty', Term.isNamedNode),
      Datatype: replace('Datatype', Term.isNamedNode),
      Individual: replace('Individual', Term.isResource),
      Literal: replace('Literal', Term.isLiteral),
    });
    return fits ? Option.some(grounded) : Option.none();
  }

  // ---------------------------------------------------------------------------
  // Entailed axioms
  // ---------------------------------------------------------------------------

  /** The solutions that extend `bindings` so that an axiom is entailed. */
  entailed(template: Axiom, bindings: Bindings): Answer<Bindings> {
    return Option.match(this.ground(template, bindings), {
      onNone: () => Effect.succeed([]),
      onSome: (axiom) =>
        Option.match(this.step(axiom), {
          onNone: () => Effect.map(this.entails(axiom), (holds) => (holds ? [bindings] : [])),
          onSome: ({ name, values, isExact }) =>
            Effect.flatMap(values, (terms) => {
              const extended = terms.map((term) => bind(bindings, name, term));
              return isExact
                ? Effect.succeed(extended)
                : forEachFlat(extended, (each) => this.entailed(axiom, each));
            }),
        }),
    });
  }

  /** The next variable to bind, by the most direct question there is; `None` if all are. */
  step(axiom: Axiom): Option.Option<Step> {
    return Option.orElse(this.directStep(axiom), () =>
      Option.map(Array.head(variablesOf(axiom)), ([name, position]) => ({
        name,
        values: this.domain(position),
        isExact: false,
      })),
    );
  }

  directStep(axiom: Axiom): Option.Option<Step> {
    if (Predicate.isTagged(axiom, 'ClassAssertion'))
      return this.memberStep(axiom.type, axiom.individual);
    if (Predicate.isTagged(axiom, 'SubClassOf'))
      return this.subClassStep(axiom.subClass, axiom.superClass);
    if (Predicate.isTagged(axiom, 'EquivalentClasses')) return this.equivalentStep(axiom.classes);
    if (Predicate.isTagged(axiom, 'SameIndividual')) return this.sameStep(axiom.individuals);
    if (Predicate.isTagged(axiom, 'ObjectPropertyAssertion') && !axiom.negative)
      return this.relatedStep(axiom.property, axiom.subject, axiom.object);
    return Predicate.isTagged(axiom, 'DataPropertyAssertion') && !axiom.negative
      ? this.valueStep(axiom.property, axiom.subject, axiom.value)
      : Option.none();
  }

  memberStep(type: ClassExpression, individual: Individual): Option.Option<Step> {
    const { reasoner } = this.queried;
    const member = variableOf(individual);
    if (Option.isSome(member))
      return isGroundClass(type)
        ? Option.some({ name: member.value, values: this.instances(type), isExact: true })
        : Option.none();
    return Option.map(classVariable(type), (name) => ({
      name,
      values: this.remember('types', [individual], reasoner.types(individual)),
      isExact: true,
    }));
  }

  subClassStep(sub: ClassExpression, sup: ClassExpression): Option.Option<Step> {
    if (isGroundClass(sub))
      return Option.map(classVariable(sup), (name) => ({
        name,
        values: this.superClasses(sub),
        isExact: true,
      }));
    return isGroundClass(sup)
      ? Option.map(classVariable(sub), (name) => ({
          name,
          values: this.subClasses(sup),
          isExact: true,
        }))
      : Option.none();
  }

  equivalentStep(classes: ReadonlyArray<ClassExpression>): Option.Option<Step> {
    const [left, right] = classes;
    if (left === undefined || right === undefined || classes.length !== 2) return Option.none();
    const [known, open] = isGroundClass(left) ? [left, right] : [right, left];
    if (!isGroundClass(known)) return Option.none();
    return Option.map(classVariable(open), (name) => ({
      name,
      values: Effect.zipWith(this.superClasses(known), this.subClasses(known), both),
      isExact: true,
    }));
  }

  sameStep(individuals: ReadonlyArray<Individual>): Option.Option<Step> {
    const [left, right] = individuals;
    if (left === undefined || right === undefined || individuals.length !== 2) return Option.none();
    const [known, open] = isGround(left) ? [left, right] : [right, left];
    if (!isGround(known)) return Option.none();
    return Option.map(variableOf(open), (name) => ({
      name,
      values: this.remember('same', [known], this.queried.reasoner.sameIndividuals(known)),
      isExact: true,
    }));
  }

  relatedStep(
    property: ObjectProperty,
    subject: Individual,
    object: Individual,
  ): Option.Option<Step> {
    if (!isGround(property.iri)) return Option.none();
    const { reasoner } = this.queried;
    const values = (forward: ObjectProperty, from: Individual) =>
      this.remember('related', [forward, from], reasoner.objectValues(forward, from));
    if (isGround(subject))
      return Option.map(variableOf(object), (name) => ({
        name,
        values: values(property, subject),
        isExact: true,
      }));
    return isGround(object)
      ? Option.map(variableOf(subject), (name) => ({
          name,
          values: values(inverse(property), object),
          isExact: true,
        }))
      : Option.none();
  }

  valueStep(
    property: Term.NamedNode,
    subject: Individual,
    value: Term.Literal,
  ): Option.Option<Step> {
    if (!isGround(property)) return Option.none();
    if (isGround(subject))
      return Option.map(variableOf(value), (name) => ({
        name,
        values: this.remember(
          'values',
          [property, subject],
          this.queried.reasoner.dataValues(property, subject),
        ),
        isExact: true,
      }));
    return isGround(value)
      ? Option.map(variableOf(subject), (name) => ({
          name,
          values: this.instances(ClassExpression.DataHasValue({ property, value })),
          isExact: true,
        }))
      : Option.none();
  }

  // ---------------------------------------------------------------------------
  // Triples
  // ---------------------------------------------------------------------------

  stated(pattern: Ast.TriplePattern, bindings: Bindings): ReadonlyArray<Bindings> {
    const group = groundPattern(pattern, bindings);
    const { subject, predicate, object } = group.quad;
    if (
      (subject !== undefined && !Term.isSubject(subject)) ||
      (predicate !== undefined && !Term.isNamedNode(predicate))
    )
      return [];
    return Array.filterMap(
      Dataset.match(this.queried.stated, {
        ...(subject !== undefined && { subject }),
        ...(predicate !== undefined && { predicate }),
        ...(object !== undefined && { object }),
      }),
      (quad) => bindQuad(group, bindings, quad),
    );
  }

  /** A triple by any property: what the graph states, and what is entailed of individuals. */
  triple(pattern: Ast.TriplePattern, bindings: Bindings): Answer<Bindings> {
    const { predicate } = pattern;
    const bound = ground(predicate, bindings);
    /** The solutions with the predicate, if it is a variable, bound to each of these. */
    const by = (
      properties: ReadonlyArray<Term.GroundTerm>,
      kind: 'Class' | 'ObjectProperty' | 'DataProperty',
    ): Answer<Bindings> =>
      Option.match(assertion(pattern, kind), {
        onNone: () => Effect.succeed([]),
        onSome: (axiom) =>
          forEachFlat(
            properties.filter(({ key }) => Option.isNone(bound) || bound.value.key === key),
            (property) =>
              this.entailed(
                axiom,
                Term.isVariable(predicate) ? bind(bindings, predicate.value, property) : bindings,
              ),
          ),
      });
    const { domains } = this.queried;
    return Effect.map(
      Effect.all(
        [
          by([...domains.ObjectProperty.values()], 'ObjectProperty'),
          by([...domains.DataProperty.values()], 'DataProperty'),
          by([rdf.type], 'Class'),
        ],
        { concurrency: 1 },
      ),
      (found) => distinct([...this.stated(pattern, bindings), ...found.flat()]),
    );
  }

  // ---------------------------------------------------------------------------
  // Conditions
  // ---------------------------------------------------------------------------

  solve(condition: Condition, bindings: Bindings): Answer<Bindings> {
    if (Predicate.isTagged(condition, 'Entailed')) return this.entailed(condition.axiom, bindings);
    if (Predicate.isTagged(condition, 'Triple')) return this.triple(condition.pattern, bindings);
    if (Predicate.isTagged(condition, 'Stated'))
      return Effect.succeed(this.stated(condition.pattern, bindings));
    return Effect.map(this.entities(condition.kind), (terms) => {
      const { subject } = condition.pattern;
      const known = ground(subject, bindings);
      if (Option.isSome(known))
        return terms.some(({ key }) => key === known.value.key) ? [bindings] : [];
      return Term.isVariable(subject)
        ? terms.map((term) => bind(bindings, subject.value, term))
        : [];
    });
  }

  entities(kind: Extract<Condition, { readonly _tag: 'Declared' }>['kind']) {
    if (kind === 'AnnotationProperty')
      return Effect.succeed(
        this.queried.reasoner.ontology.axioms.flatMap((axiom): ReadonlyArray<Term.GroundTerm> =>
          Predicate.isTagged(axiom, 'Declaration') && axiom.kind === kind ? [axiom.iri] : [],
        ),
      );
    return kind === 'NamedIndividual'
      ? Effect.map(this.domain('Individual'), Array.filter(Term.isNamedNode))
      : this.domain(kind);
  }

  /** Roughly how many solutions a condition gives, or how much work it is, once these are bound. */
  cost(condition: Condition, bound: ReadonlySet<string>): number {
    const { domains } = this.queried;
    const individuals = domains.Individual.size + 1;
    if (Predicate.isTagged(condition, 'Triple') || Predicate.isTagged(condition, 'Stated')) {
      const { subject, predicate, object } = condition.pattern;
      const isOpen = (term: Ast.TermPattern): boolean =>
        Term.isVariable(term) && !bound.has(term.value);
      const ends = Number(isOpen(subject)) + Number(isOpen(object));
      if (Predicate.isTagged(condition, 'Stated')) return ends / 2 + Number(isOpen(predicate));
      const properties = isOpen(predicate)
        ? domains.ObjectProperty.size + domains.DataProperty.size + 1
        : 1;
      return properties * (ends === 2 ? individuals : 1) + ends;
    }
    if (Predicate.isTagged(condition, 'Declared')) return 1;
    const open = variablesOf(condition.axiom).filter(([name]) => !bound.has(name));
    return open
      .slice(1)
      .reduce(
        (cost, [, position]) => cost * (domains[position].size + 1),
        Math.min(open.length, 1),
      );
  }

  /** The solutions that meet all the conditions, taking the cheapest first. */
  all(
    conditions: ReadonlyArray<Condition>,
    solutions: ReadonlyArray<Bindings>,
    bound: ReadonlySet<string>,
  ): Answer<Bindings> {
    if (Array.isReadonlyArrayEmpty(conditions) || Array.isReadonlyArrayEmpty(solutions))
      return Effect.succeed(solutions);
    const costs = Array.map(conditions, (condition) => this.cost(condition, bound));
    const least = Math.min(...costs);
    const [next, ...others] = [
      ...conditions.filter((_, index) => costs[index] === least),
      ...conditions.filter((_, index) => costs[index] !== least),
    ];
    if (next === undefined) return Effect.succeed(solutions);
    return Effect.flatMap(
      forEachFlat(solutions, (bindings) => this.solve(next, bindings)),
      (extended) => this.all(others, extended, new Set([...bound, ...variablesOfCondition(next)])),
    );
  }
}

/**
 * The solutions of a basic graph pattern that extend `initial`, without the
 * query's blank nodes: one for each way of choosing them.
 *
 * @internal
 */
export const solve = (
  queried: Queried,
  patterns: ReadonlyArray<Ast.TriplePattern>,
  initial: Bindings,
): Answer<Bindings> => {
  const solver = new Solver(queried);
  return Effect.map(
    forEachFlat(conditionsOf(patterns, queried.kindsOf), (conditions) =>
      solver.all(conditions, [initial], new Set(initial.map.keys())),
    ),
    (solutions) =>
      distinct(solutions).map(({ map }) => {
        const kept = StringMap.empty<Term.GroundTerm>();
        map.forEach((term, name) => {
          if (!name.startsWith('@') || initial.map.has(name)) kept.set(name, term);
        });
        return new Bindings(kept);
      }),
  );
};

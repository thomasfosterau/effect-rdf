/**
 * Reasoning over OWL 2 ontologies: consistency, entailment, and finding the
 * instances, classes and values that are entailed.
 *
 * It is a complete reasoner for OWL 2 DL under the direct semantics, so an
 * answer rests on every model of the ontology, not on a set of rules.
 *
 * @since 0.9.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import * as Term from '../Term.ts';
import { owl } from '../Vocab.ts';
import type { Axiom, EntityKind } from './Axiom.ts';
import type { ClassExpression, Individual, ObjectProperty } from './ClassExpression.ts';
import { Knowledge, TOP } from './internal/knowledge.ts';
import { holds, reach, type Truth } from './internal/model.ts';
import { counterexamples, isIn, type Question, something } from './internal/questions.ts';
import * as Ranges from './internal/ranges.ts';
import { type Node, Tableau } from './internal/tableau.ts';
import * as Ontology from './Ontology.ts';

/**
 * A question was given up because it took more than `Options.maxSteps`.
 *
 * @since 0.9.0
 * @category errors
 */
export class ReasonerError extends Schema.TaggedError<
  ReasonerError,
  { readonly brand: unique symbol }
>()('ReasonerError', { message: Schema.String }) {}

/**
 * Why a question has no answer: it was given up, or it asks about something
 * OWL 2 DL does not allow.
 *
 * @since 0.9.0
 * @category errors
 */
export type QuestionError = ReasonerError | Ontology.OntologyError;

/**
 * @since 0.9.0
 * @category models
 */
export interface Options {
  /**
   * How much work to put into one question before giving it up. Reasoning in
   * OWL 2 DL can take time beyond any exponential of the ontology's size, so a
   * hostile ontology would otherwise never finish. Defaults to 5,000,000 steps,
   * some seconds.
   */
  readonly maxSteps?: number;
}

/**
 * An ontology that can be asked about. An inconsistent ontology entails every
 * axiom, and every individual is an instance of every class.
 *
 * Blank nodes in a question are the ontology's own anonymous individuals.
 *
 * @since 0.9.0
 * @category models
 */
export interface Reasoner {
  readonly ontology: Ontology.Ontology;
  readonly signature: Ontology.Signature;
  /** Whether the ontology has a model: whether it does not contradict itself. */
  readonly isConsistent: Effect.Effect<boolean, ReasonerError>;
  /** Whether a class can have an instance. */
  readonly isSatisfiable: (expression: ClassExpression) => Effect.Effect<boolean, QuestionError>;
  /** Whether an axiom holds in every model of the ontology. */
  readonly entails: (axiom: Axiom) => Effect.Effect<boolean, QuestionError>;
  /** The ontology's individuals that are entailed to be instances of a class. */
  readonly instances: (
    expression: ClassExpression,
  ) => Effect.Effect<ReadonlyArray<Individual>, QuestionError>;
  /** The named classes an individual is entailed to be an instance of, `owl:Thing` included. */
  readonly types: (
    individual: Individual,
  ) => Effect.Effect<ReadonlyArray<Term.NamedNode>, QuestionError>;
  /** The named classes entailed to contain a class, equivalent ones and `owl:Thing` included. */
  readonly superClasses: (
    expression: ClassExpression,
  ) => Effect.Effect<ReadonlyArray<Term.NamedNode>, QuestionError>;
  /** The named classes a class is entailed to contain, equivalent ones and `owl:Nothing` included. */
  readonly subClasses: (
    expression: ClassExpression,
  ) => Effect.Effect<ReadonlyArray<Term.NamedNode>, QuestionError>;
  /** The ontology's individuals that a property is entailed to relate an individual to. */
  readonly objectValues: (
    property: ObjectProperty,
    individual: Individual,
  ) => Effect.Effect<ReadonlyArray<Individual>, QuestionError>;
  /**
   * The ontology's literals that a property is entailed to give an individual.
   * Of literals with the same value, those stated of the individual are
   * given, or else one of them.
   */
  readonly dataValues: (
    property: Term.NamedNode,
    individual: Individual,
  ) => Effect.Effect<ReadonlyArray<Term.Literal>, QuestionError>;
  /** The ontology's individuals that are entailed to be the same as one, itself included. */
  readonly sameIndividuals: (
    individual: Individual,
  ) => Effect.Effect<ReadonlyArray<Individual>, QuestionError>;
}

/** How many steps to take before letting other fibers run. */
const SLICE = 5000;

const MAX_STEPS = 5_000_000;

const NO_DEPS: ReadonlyArray<number> = [];

/** The literals an ontology mentions, by value. */
type Literals = ReadonlyMap<string, ReadonlyArray<Term.Literal>>;

const literalsOf = (ontology: Ontology.Ontology): Literals => {
  const literals = new Map<string, Map<string, Term.Literal>>();
  const note = (literal: Term.Literal): void =>
    Option.match(Ranges.valueOf(literal), {
      onNone: () => undefined,
      onSome: ({ key }) => {
        const same = literals.get(key) ?? new Map<string, Term.Literal>();
        same.set(literal.key, literal);
        literals.set(key, same);
      },
    });
  ontology.axioms.forEach((axiom) => {
    if (Predicate.isTagged(axiom, 'DataPropertyAssertion')) note(axiom.value);
  });
  return new Map([...literals].map(([key, same]) => [key, [...same.values()]]));
};

/** The answers a question can have before it is asked, from the model at hand. */
interface Candidate<A> {
  readonly value: A;
  readonly truth: Truth;
}

/** Holds the tableau, which one question at a time can use. */
class Session {
  readonly kb: Knowledge;
  readonly tableau: Tableau;
  readonly literals: Literals;
  readonly ontology: Ontology.Ontology;
  readonly signature: Ontology.Signature;
  readonly #maxSteps: number;
  /** Whether the tableau holds a model of the ontology, with no question asked of it. */
  #isReady = false;
  #consistent = Option.none<boolean>();
  readonly #above = new Map<number, ReadonlyArray<Term.NamedNode>>();

  constructor(kb: Knowledge, ontology: Ontology.Ontology, options: Options) {
    this.kb = kb;
    this.ontology = ontology;
    this.signature = Ontology.signature(ontology);
    this.literals = literalsOf(ontology);
    this.#maxSteps = options.maxSteps ?? MAX_STEPS;
    this.tableau = new Tableau(kb);
  }

  /** Runs the tableau until it has an answer: whether there is a model. */
  readonly #run: Effect.Effect<boolean, ReasonerError> = Effect.suspend(() => {
    const outcome = this.tableau.run(SLICE, this.#maxSteps);
    if (outcome !== 'Unfinished') return Effect.succeed(outcome === 'Satisfiable');
    return this.tableau.steps >= this.#maxSteps
      ? Effect.fail(new ReasonerError({ message: `No answer after ${this.#maxSteps} steps` }))
      : Effect.flatMap(Effect.yieldNow, () => this.#run);
  });

  /** Finds a model of the ontology, unless one is at hand. False if there is none. */
  readonly model: Effect.Effect<boolean, ReasonerError> = Effect.suspend(() => {
    if (this.#isReady) return Effect.succeed(true);
    if (Option.contains(this.#consistent, false)) return Effect.succeed(false);
    this.tableau.restart();
    return Effect.tap(this.#run, (consistent) =>
      Effect.sync(() => {
        this.#consistent = Option.some(consistent);
        this.#isReady = consistent;
      }),
    );
  });

  /**
   * Whether the ontology has a model where a question's facts hold; `read` is
   * run on it while it is there.
   */
  isPossible(
    question: Question,
    read: () => void = () => undefined,
  ): Effect.Effect<boolean, ReasonerError> {
    return Effect.flatMap(this.model, (consistent) => {
      if (!consistent) return Effect.succeed(false);
      // Until it is retracted, or for good if that is interrupted, this is no model of the ontology.
      this.#isReady = false;
      this.tableau.ask([() => question(this.tableau)]);
      return Effect.tap(this.#run, (possible) =>
        Effect.sync(() => {
          if (possible) read();
          this.#isReady = this.tableau.retract();
        }),
      );
    });
  }

  /** Whether no model has any of the counterexamples. */
  isRefuted(questions: ReadonlyArray<Question>): Effect.Effect<boolean, ReasonerError> {
    return Effect.map(
      Effect.findFirst(questions, (question) => this.isPossible(question)),
      Option.isNone,
    );
  }

  /** Compiles what a question needs, failing if OWL 2 DL does not allow it. */
  compile<A>(make: (kb: Knowledge) => A): Effect.Effect<A, Ontology.OntologyError> {
    return Effect.suspend(() => {
      const made = make(this.kb);
      const [problem] = this.kb.problems.splice(0);
      return problem === undefined
        ? Effect.succeed(made)
        : Effect.fail(new Ontology.OntologyError({ message: problem }));
    });
  }

  entails(axiom: Axiom): Effect.Effect<boolean, QuestionError> {
    if (Predicate.isTagged(axiom, 'Declaration')) return Effect.sync(() => this.isDeclared(axiom));
    return Effect.flatMap(
      this.compile((kb) => counterexamples(kb, axiom)),
      (questions) => this.isRefuted(questions),
    );
  }

  isDeclared({ kind, iri }: Extract<Axiom, { readonly _tag: 'Declaration' }>): boolean {
    const names: Record<EntityKind, ReadonlyArray<Term.Term>> = {
      Class: [owl.Thing, owl.Nothing, ...this.signature.classes],
      ObjectProperty: this.signature.objectProperties,
      DataProperty: this.signature.dataProperties,
      Datatype: this.signature.datatypes,
      NamedIndividual: this.signature.individuals,
      AnnotationProperty: this.ontology.axioms.flatMap((axiom) =>
        Predicate.isTagged(axiom, 'Declaration') && axiom.kind === 'AnnotationProperty'
          ? [axiom.iri]
          : [],
      ),
    };
    return names[kind].some((name) => name.key === iri.key);
  }

  /**
   * The candidates that hold: those the model rules out are not asked about,
   * nor are those it shows to hold in every model.
   */
  confirm<A>(
    candidates: () => ReadonlyArray<Candidate<A>>,
    counterexample: (value: A) => Question,
  ): Effect.Effect<ReadonlyArray<A>, ReasonerError> {
    return Effect.flatMap(this.model, () =>
      Effect.map(
        Effect.filter(
          candidates().filter(({ truth }) => truth !== 'False'),
          ({ value, truth }) =>
            truth === 'True'
              ? Effect.succeed(true)
              : Effect.map(this.isPossible(counterexample(value)), (possible) => !possible),
          { concurrency: 1 },
        ),
        (confirmed) => confirmed.map(({ value }) => value),
      ),
    );
  }

  /** Whether an individual is in a concept: for certain, by the look of the model, or not at all. */
  #membership(node: Node, isCertain: boolean, concept: number): Truth {
    if (concept === TOP) return 'True';
    if (isCertain && node.label.get(concept)?.length === 0) return 'True';
    return holds(this.tableau, node, concept) === 'False' ? 'False' : 'Unknown';
  }

  /** The node of an individual in the model, and whether it is so in every model. */
  #nodeOf(individual: Individual): readonly [node: Node, isCertain: boolean] {
    const root = this.tableau.root(this.kb.individual(individual));
    const isCertain = this.tableau.isCertainlyItself(root);
    return [this.tableau.resolve(root), isCertain];
  }

  instances(concept: number): Effect.Effect<ReadonlyArray<Individual>, ReasonerError> {
    const complement = this.kb.not(concept);
    return this.whenConsistent(this.signature.individuals, () =>
      this.confirm(
        () =>
          this.signature.individuals.map((individual) => {
            const [node, isCertain] = this.#nodeOf(individual);
            return { value: individual, truth: this.#membership(node, isCertain, concept) };
          }),
        (individual) => isIn(this.kb.individual(individual), complement),
      ),
    );
  }

  /** `otherwise` if the ontology is inconsistent, when everything is entailed. */
  whenConsistent<A, E>(otherwise: A, answer: () => Effect.Effect<A, E>) {
    return Effect.flatMap(this.model, (consistent) =>
      consistent ? answer() : Effect.succeed(otherwise),
    );
  }

  get classes(): ReadonlyArray<Term.NamedNode> {
    return [owl.Thing, ...this.signature.classes, owl.Nothing];
  }

  types(individual: Individual): Effect.Effect<ReadonlyArray<Term.NamedNode>, ReasonerError> {
    return this.whenConsistent(this.classes, () => {
      const index = this.kb.individual(individual);
      return this.confirm(
        () => {
          const [node, isCertain] = this.#nodeOf(individual);
          return this.classes.map((iri) => ({
            value: iri,
            truth: this.#membership(node, isCertain, this.kb.className(iri)),
          }));
        },
        (iri) => isIn(index, this.kb.not(this.kb.className(iri))),
      );
    });
  }

  /** The named classes that contain a concept. */
  above(concept: number): Effect.Effect<ReadonlyArray<Term.NamedNode>, ReasonerError> {
    return Effect.suspend(() => {
      const known = this.#above.get(concept);
      if (known !== undefined) return Effect.succeed(known);
      // One model with an instance shows most of the classes it need not be in.
      let candidates: ReadonlyArray<Candidate<Term.NamedNode>> = [];
      let instance = 0;
      const question: Question = (tableau) => {
        instance = tableau.something();
        tableau.add(instance, concept, NO_DEPS);
      };
      const read = (): void => {
        const isCertain = this.tableau.isCertainlyItself(instance);
        const node = this.tableau.resolve(instance);
        candidates = this.classes.map((iri) => ({
          value: iri,
          truth: this.#membership(node, isCertain, this.kb.className(iri)),
        }));
      };
      return this.isPossible(question, read).pipe(
        Effect.flatMap((possible) =>
          possible
            ? this.confirm(
                () => candidates,
                (iri) => something(this.kb.and([concept, this.kb.not(this.kb.className(iri))])),
              )
            : Effect.succeed(this.classes),
        ),
        Effect.tap((classes) => Effect.sync(() => this.#above.set(concept, classes))),
      );
    });
  }

  below(concept: number): Effect.Effect<ReadonlyArray<Term.NamedNode>, ReasonerError> {
    const iri = this.classes.find((name) => this.kb.className(name) === concept);
    return this.whenConsistent(this.classes, () =>
      Effect.filter(
        this.classes,
        (name) => {
          const sub = this.kb.className(name);
          // What contains a name is worked out once, and answers this for every name.
          if (iri !== undefined)
            return Effect.map(this.above(sub), (above) =>
              above.some((other) => other.value === iri.value),
            );
          return this.isShownNotBelow(sub, concept)
            ? Effect.succeed(false)
            : this.isRefuted([something(this.kb.and([sub, this.kb.not(concept)]))]);
        },
        { concurrency: 1 },
      ),
    );
  }

  /** Whether the model has an element in one concept and not in the other. */
  isShownNotBelow(sub: number, sup: number): boolean {
    if (!this.#isReady) return false;
    return this.tableau.nodes.some(
      (node) =>
        node.state === 0 &&
        !node.isData &&
        node.label.has(sub) &&
        holds(this.tableau, node, sup) === 'False',
    );
  }

  objectValues(
    property: ObjectProperty,
    individual: Individual,
  ): Effect.Effect<ReadonlyArray<Individual>, QuestionError> {
    return Effect.flatMap(
      this.compile((kb) => {
        const role = kb.role(property);
        const without = this.signature.individuals.map(
          (object) => [object, kb.all(role, kb.not(kb.nominal(kb.individual(object))))] as const,
        );
        return { role, without: new Map(without) };
      }),
      ({ role, without }) =>
        this.whenConsistent(this.signature.individuals, () => {
          if (this.kb.isUniversal(role)) return Effect.succeed(this.signature.individuals);
          const subject = this.kb.individual(individual);
          return this.confirm(
            () => {
              const [node, isCertain] = this.#nodeOf(individual);
              const automaton = this.kb.get(this.kb.all(role, 1)).role;
              const { nodes, isComplete } = reach(this.tableau, node, automaton);
              return this.signature.individuals.map((object): Candidate<Individual> => {
                const [target, isCertainTarget] = this.#nodeOf(object);
                const reached = nodes.get(target.id);
                return {
                  value: object,
                  truth:
                    reached === true && isCertain && isCertainTarget
                      ? 'True'
                      : reached === undefined && isComplete
                        ? 'False'
                        : 'Unknown',
                };
              });
            },
            (object) => isIn(subject, without.get(object) ?? TOP),
          );
        }),
    );
  }

  dataValues(
    property: Term.NamedNode,
    individual: Individual,
  ): Effect.Effect<ReadonlyArray<Term.Literal>, QuestionError> {
    const stated = new Set(
      this.ontology.axioms.flatMap((axiom) =>
        Predicate.isTagged(axiom, 'DataPropertyAssertion') &&
        !axiom.negative &&
        axiom.subject.key === individual.key
          ? [axiom.value.key]
          : [],
      ),
    );
    /** Which literals to give for one value. */
    const chosen = (same: ReadonlyArray<Term.Literal>): ReadonlyArray<Term.Literal> => {
      const own = same.filter((literal) => stated.has(literal.key));
      return Array.isReadonlyArrayNonEmpty(own) ? own : same.slice(0, 1);
    };
    const all = [...this.literals.values()].flatMap(chosen);
    if (property.value === owl.topDataProperty.value) return Effect.succeed(all);
    return Effect.flatMap(
      this.compile((kb) => kb.dataRole(property)),
      (role) =>
        this.whenConsistent(all, () => {
          const subject = this.kb.individual(individual);
          return Effect.map(
            this.confirm(
              () => {
                const [node, isCertain] = this.#nodeOf(individual);
                const known = new Map<string, boolean>();
                let isOpen = this.tableau.cutShort().has(node.id);
                this.tableau.neighbours(node, role).forEach(([value, isCertainEdge]) =>
                  Option.match(this.tableau.constant(value), {
                    // It could be anything its ranges allow, which matters only if they are few.
                    onNone: () => {
                      isOpen ||= value.label.size > 0;
                    },
                    onSome: (constant) =>
                      known.set(
                        constant.value.key,
                        (isCertain && isCertainEdge && constant.isCertain) ||
                          known.get(constant.value.key) === true,
                      ),
                  }),
                );
                return [...this.literals].map(
                  ([key, same]): Candidate<ReadonlyArray<Term.Literal>> => ({
                    value: same,
                    truth:
                      known.get(key) === true
                        ? 'True'
                        : known.has(key) || isOpen
                          ? 'Unknown'
                          : 'False',
                  }),
                );
              },
              ([literal]) =>
                isIn(
                  subject,
                  literal === undefined
                    ? TOP
                    : this.kb.all(role, this.kb.not(this.kb.literal(literal))),
                ),
            ),
            (values) => values.flatMap(chosen),
          );
        }),
    );
  }

  sameIndividuals(individual: Individual): Effect.Effect<ReadonlyArray<Individual>, ReasonerError> {
    const concept = this.kb.nominal(this.kb.individual(individual));
    return Effect.map(this.instances(concept), (found) =>
      found.some((other) => other.key === individual.key) ? found : [individual, ...found],
    );
  }
}

/**
 * Makes a reasoner for an ontology. It fails if the ontology breaks a
 * restriction that OWL 2 DL puts on ontologies so that reasoning is possible,
 * such as a cardinality on a transitive property.
 *
 * The reasoner is a cache of what it has worked out. Its answers can be asked
 * for concurrently, but it works on one at a time.
 *
 * @since 0.9.0
 * @category constructors
 */
export const make = (
  ontology: Ontology.Ontology,
  options: Options = {},
): Effect.Effect<Reasoner, Ontology.OntologyError> =>
  Effect.gen(function* () {
    const kb = new Knowledge(ontology.axioms);
    const [problem] = kb.problems;
    if (problem !== undefined) return yield* new Ontology.OntologyError({ message: problem });
    const session = new Session(kb, ontology, options);
    const lock = Semaphore.makeUnsafe(1);
    const alone =
      (name: string) =>
      <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
        Effect.withSpan(lock.withPermits(1)(effect), `Reasoner.${name}`);
    const ofClass =
      <A>(name: string, answer: (concept: number) => Effect.Effect<A, ReasonerError>) =>
      (expression: ClassExpression) =>
        alone(name)(
          Effect.flatMap(
            session.compile((knowledge) => knowledge.concept(expression)),
            answer,
          ),
        );

    return {
      ontology,
      signature: session.signature,
      isConsistent: alone('isConsistent')(session.model),
      isSatisfiable: ofClass('isSatisfiable', (concept) => session.isPossible(something(concept))),
      entails: (axiom) => alone('entails')(session.entails(axiom)),
      instances: ofClass('instances', (concept) => session.instances(concept)),
      types: (individual) => alone('types')(Effect.suspend(() => session.types(individual))),
      superClasses: ofClass('superClasses', (concept) => session.above(concept)),
      subClasses: ofClass('subClasses', (concept) => session.below(concept)),
      objectValues: (property, individual) =>
        alone('objectValues')(Effect.suspend(() => session.objectValues(property, individual))),
      dataValues: (property, individual) =>
        alone('dataValues')(Effect.suspend(() => session.dataValues(property, individual))),
      sameIndividuals: (individual) =>
        alone('sameIndividuals')(Effect.suspend(() => session.sameIndividuals(individual))),
    } satisfies Reasoner;
  });

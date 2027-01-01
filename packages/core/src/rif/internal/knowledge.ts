/**
 * What a combination of documents and graphs says: its facts and its rules.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Match from 'effect/Match';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Dataset from '../../Dataset.ts';
import { isMembershipProperty } from '../../Rdfs.ts';
import * as Term from '../../Term.ts';
import { rdf, rdfs } from '../../Vocab.ts';
import type { Combination } from '../Combination.ts';
import type { Document, Expression, Formula, Rule } from '../Document.ts';
import { type Clause, Compiler, planOf, Rejected, Relations } from './compiler.ts';
import { type Budget, saturate } from './engine.ts';
import type { Relation, Tuple } from './facts.ts';
import { axiomsOf, type Regime, rulesOf, strongest } from './profiles.ts';
import { LimitExceeded, type ListValue, type TermValue, type Value, Values } from './values.ts';
import { PLAIN_LITERAL, RIF_IRI, RIF_LOCAL } from './vocabulary.ts';

const reject = (message: string): never => {
  throw new Rejected(message);
};

/** What a constant is used as. RIF gives each constant one use. */
type Use = 'an individual' | 'a predicate' | 'a built-in function' | 'a built-in predicate';

/** Checks that no constant has two uses, over all documents. */
class Uses {
  readonly #uses = new Map<string, Use>();

  document({ rules }: Document, index: number): void {
    const locals = (name: string): string => `${index} ${name}`;
    rules.forEach(({ head, body }) => {
      [...head, body].forEach((formula) => this.#formula(formula, locals));
    });
  }

  #note(name: string, use: Use): void {
    const known = this.#uses.get(name);
    if (known !== undefined && known !== use) reject(`${name} is used as ${known} and as ${use}`);
    this.#uses.set(name, use);
  }

  #formula(formula: Formula, local: (name: string) => string): void {
    const individual = (expression: Expression): void => this.#expression(expression, local);
    Match.valueTags(formula, {
      And: ({ formulas }) => formulas.forEach((child) => this.#formula(child, local)),
      Or: ({ formulas }) => formulas.forEach((child) => this.#formula(child, local)),
      Exists: (exists) => this.#formula(exists.formula, local),
      Atom: ({ args, predicate }) => {
        this.#note(
          Predicate.isTagged(predicate, 'Local') ? local(predicate.name) : predicate.term.key,
          'a predicate',
        );
        args.forEach(individual);
      },
      Test: ({ args, predicate }) => {
        this.#note(predicate.key, 'a built-in predicate');
        args.forEach(individual);
      },
      Frame: ({ object, slots }) => {
        individual(object);
        slots.forEach(({ key, value }) => {
          individual(key);
          individual(value);
        });
      },
      Member: (member) => [member.instance, member.class].forEach(individual),
      Equal: ({ left, right }) => [left, right].forEach(individual),
    });
  }

  #expression(expression: Expression, local: (name: string) => string): void {
    const all = (expressions: ReadonlyArray<Expression>): void =>
      expressions.forEach((each) => this.#expression(each, local));
    Match.valueTags(expression, {
      Constant: ({ term }) => this.#note(term.key, 'an individual'),
      Local: ({ name }) => this.#note(local(name), 'an individual'),
      Variable: () => undefined,
      List: ({ items }) => all(items),
      Call: (call) => {
        this.#note(call.function.key, 'a built-in function');
        all(call.args);
      },
    });
  }
}

/** What a rule concludes, to say which rule is meant. */
const nameOf = ({ head: [conclusion] }: Rule): string => {
  const name =
    conclusion === undefined
      ? undefined
      : Predicate.isTagged(conclusion, 'Atom')
        ? conclusion.predicate
        : conclusion.slots[0]?.key;
  return Predicate.isTagged(name, 'Constant')
    ? `The rule for ${name.term.key}`
    : Predicate.isTagged(name, 'Local')
      ? `The rule for "${name.name}"`
      : 'A rule';
};

const UNSAFE = 'is not safe: something in it has a variable that nothing gives a value to';

/** The nodes of a graph that are well-formed lists, each after the lists it holds. */
const listsOf = (
  dataset: Dataset.Dataset,
): ReadonlyArray<{
  readonly node: Term.Resource;
  readonly first: Term.Object;
  readonly rest: Term.Resource;
}> => {
  const cells = new Map<
    string,
    { readonly node: Term.Resource; readonly first: Term.Object; readonly rest: Term.Resource }
  >();
  Dataset.match(dataset, { predicate: rdf.rest }).forEach(({ subject, object }) => {
    if (!Term.isResource(subject) || !Term.isResource(object)) return;
    const firsts = Dataset.objectsOf(dataset, subject, rdf.first);
    const rests = Dataset.objectsOf(dataset, subject, rdf.rest);
    const [first] = firsts;
    if (first !== undefined && firsts.length === 1 && rests.length === 1)
      cells.set(subject.key, { node: subject, first, rest: object });
  });
  // A cell waits for its rest, and for its first item if that is a cell too.
  const waiting = new Map<string, number>();
  const dependents = MutableHashMap.empty<string, Array<string>>();
  const ready: Array<string> = [];
  cells.forEach(({ first, rest }, key) => {
    const needs = [
      ...(rest.key === rdf.nil.key ? [] : [rest.key]),
      ...(cells.has(first.key) ? [first.key] : []),
    ];
    waiting.set(key, needs.length);
    if (Array.isReadonlyArrayEmpty(needs)) ready.push(key);
    needs.forEach((need) => {
      const known = Option.getOrElse(MutableHashMap.get(dependents, need), (): Array<string> => []);
      known.push(key);
      MutableHashMap.set(dependents, need, known);
    });
  });
  // `ready` grows as it is gone through; what is in a cycle never gets there.
  for (const key of ready) {
    Option.getOrElse(MutableHashMap.get(dependents, key), (): Array<string> => []).forEach(
      (dependent) => {
        const left = (waiting.get(dependent) ?? 0) - 1;
        waiting.set(dependent, left);
        if (left === 0) ready.push(dependent);
      },
    );
  }
  return ready.flatMap((key) => cells.get(key) ?? []);
};

/** A triple whose subject can be a literal too. */
type Statement = readonly [Term.GroundTerm, Term.NamedNode, Term.Object];

/** What RDF and RDFS say of a term because of what it is. */
const typesOf = ({ literal, term }: TermValue, isRdfs: boolean): ReadonlyArray<Statement> => {
  if (isMembershipProperty(term)) {
    const property: Statement = [term, rdf.type, rdf.Property];
    return isRdfs
      ? [
          property,
          [term, rdf.type, rdfs.ContainerMembershipProperty],
          [term, rdfs.domain, rdfs.Resource],
          [term, rdfs.range, rdfs.Resource],
        ]
      : [property];
  }
  if (!isRdfs) return [];
  if (Term.isTriple(term)) return [[term, rdf.type, rdfs.Proposition]];
  return Term.isLiteral(term) && Option.isSome(literal)
    ? [
        [term, rdf.type, term.datatype],
        [term.datatype, rdf.type, rdfs.Datatype],
      ]
    : [];
};

/** @internal */
export class Knowledge {
  readonly values = new Values();
  readonly relations = new Relations();
  readonly #clauses: Array<Clause> = [];
  readonly #regime: Regime;
  readonly #maxFacts: number;
  #facts = 0;
  /** The positions of the triples the graphs state. */
  readonly #stated = new Set<number>();
  /** The lists that are described by triples already. */
  readonly #described = new Set<Value>();

  constructor(combination: Combination, options: { maxFacts: number; owlAsRdfs: boolean }) {
    const { documents, graphs } = combination;
    this.#maxFacts = options.maxFacts;
    const regime = strongest(
      graphs.map(({ profile }) => profile),
      options.owlAsRdfs,
    );
    this.#regime = Result.isSuccess(regime) ? regime.success : reject(regime.failure);
    const uses = new Uses();
    documents.forEach((document, index) => uses.document(document, index));
    graphs.forEach(({ dataset }) => this.#load(dataset));
    axiomsOf(this.#regime).forEach(({ subject, predicate, object }) =>
      this.#state([subject, predicate, object]),
    );
    [...documents, { rules: rulesOf(this.#regime) }].forEach(({ rules }) => {
      const compiler = new Compiler(this.values, this.relations);
      rules.forEach((rule) => {
        const clauses = compiler.rule(rule);
        if (clauses.some((clause) => Option.isNone(planOf(clause, Option.none()))))
          reject(`${nameOf(rule)} ${UNSAFE}`);
        this.#clauses.push(...clauses);
      });
    });
  }

  /** Adds a graph, whose blank nodes are its own. */
  #load(dataset: Dataset.Dataset): void {
    const taken = MutableHashMap.empty<string, Term.BlankNode>();
    const relabelled = Dataset.map(dataset, (quad) =>
      Term.mapTerms(
        new Term.Quad(quad.subject, quad.predicate, quad.object, Term.defaultGraph),
        (node) => {
          if (!Term.isBlankNode(node)) return node;
          const known = MutableHashMap.get(taken, node.key);
          if (Option.isSome(known)) return known.value;
          const own = this.values.isKnown(node) ? this.values.fresh() : node;
          MutableHashMap.set(taken, node.key, own);
          // Known from now on, also if it is only ever met inside a triple term.
          this.values.of(own);
          return own;
        },
      ),
    );
    const lists = new Map<string, Value>();
    const valueOf = (term: Term.GroundTerm): Value => lists.get(term.key) ?? this.values.of(term);
    for (const { node, first, rest } of listsOf(relabelled)) {
      const list = this.values.cons(valueOf(first), valueOf(rest));
      lists.set(node.key, list);
      this.values.name(list, node);
    }
    for (const { subject, predicate, object } of relabelled) {
      if (Term.isLiteral(object) && NOT_RDF.has(object.datatype.value))
        reject(`A graph has a literal of the datatype <${object.datatype.value}>`);
      const { position } = this.#add(this.relations.triples, [
        valueOf(subject),
        valueOf(predicate),
        valueOf(object),
      ]);
      this.#stated.add(position);
    }
  }

  #state(statement: Statement): void {
    this.#add(
      this.relations.triples,
      statement.map((term) => this.values.of(term)),
    );
  }

  #add(relation: Relation, tuple: Tuple) {
    const added = relation.add(tuple);
    if (!added.isNew) return added;
    this.#facts++;
    if (this.#facts > this.#maxFacts)
      throw new LimitExceeded(`More than ${this.#maxFacts} facts follow (see \`maxFacts\`)`);
    if (relation === this.relations.triples) tuple.forEach((value) => this.#mention(value));
    return added;
  }

  /** Adds what holds of a value because of what it is, once it is in a triple. */
  #mention(value: Value): void {
    if (this.#described.has(value)) return;
    this.#described.add(value);
    if (Predicate.isTagged(value, 'List')) this.#describe(value);
    else if (this.#regime !== 'Simple')
      typesOf(value, this.#regime === 'RDFS').forEach((statement) => this.#state(statement));
  }

  /** Adds the triples of a list. */
  #describe(list: ListValue): void {
    // Every tail is marked first, so that none is described from within another.
    const tails: Array<ListValue> = [];
    let tail: Value = list;
    while (Predicate.isTagged(tail, 'List')) {
      tails.push(tail);
      this.#described.add(tail);
      tail = tail.rest;
    }
    const { triples } = this.relations;
    const first = this.values.of(rdf.first);
    const rest = this.values.of(rdf.rest);
    tails.forEach((cell) => {
      this.#add(triples, [cell, first, cell.first]);
      this.#add(triples, [cell, rest, cell.rest]);
    });
  }

  /** Finds everything that follows, or stops and returns true once one of the goals does. */
  saturate(budget: Budget, goals: ReadonlyArray<Clause> = []): Generator<void, boolean> {
    return saturate(
      this.#clauses,
      goals,
      this.relations.all,
      this.values,
      budget,
      (relation, tuple) => {
        budget.charge(1);
        this.#add(relation, tuple);
      },
    );
  }

  /** The triples that follow and are not stated, less the ones RDF can't say. */
  inferred(): Dataset.Dataset {
    return Dataset.fromIterable(
      this.relations.triples.tuples.flatMap(([subject, predicate, object], position) => {
        if (
          this.#stated.has(position) ||
          subject === undefined ||
          predicate === undefined ||
          object === undefined
        )
          return [];
        const resource = this.values.term(subject);
        const property = this.values.term(predicate);
        return Term.isLiteral(resource) || !Term.isNamedNode(property)
          ? []
          : [Term.quad(resource, property, this.values.term(object))];
      }),
    );
  }

  /**
   * A condition as clauses, of which one has to hold, with the steps to find
   * their solutions by and the numbers of the condition's variables.
   */
  question(formula: Formula) {
    const { clauses, names } = new Compiler(this.values, this.relations).question(formula);
    const plans = clauses.map((clause) => ({
      steps: Option.getOrElse(planOf(clause, Option.none()), () =>
        reject(`The condition ${UNSAFE}`),
      ),
    }));
    return { clauses, plans, names: Array.fromIterable(names) };
  }
}

/** Datatypes that RIF writes as something else, so a graph must not have them. */
const NOT_RDF: ReadonlySet<string> = new Set([RIF_IRI, RIF_LOCAL, PLAIN_LITERAL]);

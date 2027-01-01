/**
 * Turns rules into conjunctions, and those into steps that each either look
 * facts up or compute with values already at hand.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import { rdf } from '../../Vocab.ts';
import type { Conclusion, Constant, Expression, Formula, Local, Rule } from '../Document.ts';
import {
  type BuiltInOf,
  functionOf,
  IRI_STRING,
  iriOfString,
  LIST_CONTAINS,
  MAKE_LIST,
  predicateOf,
  stringOfIri,
} from './builtins.ts';
import { Relation } from './facts.ts';
import type { Value, Values } from './values.ts';

/**
 * Thrown for a rule that can't be run, and caught where compiling starts.
 *
 * @internal
 */
export class Rejected {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

const reject = (message: string): never => {
  throw new Rejected(message);
};

/**
 * A value, or the number of the variable that has it.
 *
 * @internal
 */
export type Operand = Value | number;

/** @internal */
export type Conjunct =
  | {
      readonly _tag: 'Scan';
      readonly relation: Relation;
      readonly args: ReadonlyArray<Operand>;
    }
  | {
      readonly _tag: 'Call';
      readonly builtIn: BuiltInOf<Value>;
      readonly args: ReadonlyArray<Operand>;
      readonly result: Operand;
    }
  | {
      readonly _tag: 'Test';
      readonly builtIn: BuiltInOf<boolean>;
      readonly args: ReadonlyArray<Operand>;
    }
  | { readonly _tag: 'Equal'; readonly left: Operand; readonly right: Operand }
  | { readonly _tag: 'IriString'; readonly iri: Operand; readonly text: Operand }
  | { readonly _tag: 'Item'; readonly list: Operand; readonly item: Operand };

/** @internal */
export interface Conclude {
  readonly relation: Relation;
  readonly args: ReadonlyArray<Operand>;
}

/**
 * A rule whose body is a conjunction. What its conclusions compute is part of
 * the body.
 *
 * @internal
 */
export interface Clause {
  readonly body: ReadonlyArray<Conjunct>;
  readonly head: ReadonlyArray<Conclude>;
}

/** How many conjuncts the alternatives of one rule can come to, written out. */
const MAX_CONJUNCTS = 10_000;

type Alternatives = ReadonlyArray<ReadonlyArray<Conjunct>>;

/**
 * The relations of a set of documents. Predicates are values, so one relation
 * is for one value and one number of arguments.
 *
 * @internal
 */
export class Relations {
  readonly triples = new Relation();
  readonly #atoms = new Map<string, Relation>();
  readonly all: Array<Relation> = [this.triples];

  of(predicate: Value, arity: number): Relation {
    const key = `${predicate.id}/${arity}`;
    const known = this.#atoms.get(key);
    if (known !== undefined) return known;
    const relation = new Relation();
    this.#atoms.set(key, relation);
    this.all.push(relation);
    return relation;
  }
}

/**
 * Compiles the rules of one document, which shares no `rif:local` constant
 * with any other.
 *
 * @internal
 */
export class Compiler {
  readonly #values: Values;
  readonly #relations: Relations;
  readonly #locals = new Map<string, Value>();

  constructor(values: Values, relations: Relations) {
    this.#values = values;
    this.#relations = relations;
  }

  rule(rule: Rule): ReadonlyArray<Clause> {
    const body = new Body(this);
    const names: Map<string, number> = new Map();
    const alternatives = body.alternatives(rule.body, names);
    const computed: Array<Conjunct> = [];
    const head = rule.head.flatMap((conclusion) =>
      this.#conclude(body, conclusion, names, computed),
    );
    return alternatives.map((conjuncts) => ({
      body: [...conjuncts, ...computed],
      head,
    }));
  }

  /** A condition to find the solutions of, and the variables of it that are free. */
  question(formula: Formula) {
    const body = new Body(this);
    const names: Map<string, number> = new Map();
    const alternatives = body.alternatives(formula, names);
    return {
      clauses: alternatives.map((conjuncts) => ({
        body: conjuncts,
        head: [],
      })),
      names,
    };
  }

  #conclude(
    body: Body,
    conclusion: Conclusion,
    names: Map<string, number>,
    computed: Array<Conjunct>,
  ): ReadonlyArray<Conclude> {
    const operand = (expression: Expression) =>
      body.operand(expression, names, (conjunct) => computed.push(conjunct));
    return body.facts(conclusion, operand);
  }

  relation(predicate: Constant | Local, arity: number): Relation {
    return this.#relations.of(this.constant(predicate), arity);
  }

  get triples(): Relation {
    return this.#relations.triples;
  }

  constant(constant: Constant | Local): Value {
    if (Predicate.isTagged(constant, 'Constant')) return this.#values.of(constant.term);
    const known = this.#locals.get(constant.name);
    if (known !== undefined) return known;
    const value = this.#values.of(this.#values.fresh());
    this.#locals.set(constant.name, value);
    return value;
  }

  list(items: ReadonlyArray<Value>): Value {
    return this.#values.list(items);
  }
}

type Single = Exclude<Formula, { _tag: 'And' | 'Or' | 'Exists' }>;

/** The body of one rule, whose variables it numbers. */
class Body {
  readonly #compiler: Compiler;
  variables = 0;

  constructor(compiler: Compiler) {
    this.#compiler = compiler;
  }

  #variable(names: Map<string, number>, name: string): number {
    const known = names.get(name);
    if (known !== undefined) return known;
    const made = this.variables++;
    names.set(name, made);
    return made;
  }

  /** The conjunctions of which one has to hold for a formula to. */
  alternatives(formula: Formula, names: Map<string, number>): Alternatives {
    const conjunction = (single: Single): Alternatives => {
      const conjuncts: Array<Conjunct> = [];
      const add = (conjunct: Conjunct): void => {
        conjuncts.push(conjunct);
      };
      this.#conjunct(single, (expression) => this.operand(expression, names, add), add);
      return [conjuncts];
    };
    return Match.valueTags(formula, {
      And: ({ formulas }) =>
        this.#product(formulas.map((child) => this.alternatives(child, names))),
      Or: ({ formulas }) => formulas.flatMap((child) => this.alternatives(child, names)),
      Exists: (exists) => {
        // A variable of the same name outside is another one.
        const inner = new Map(names);
        exists.variables.forEach((name) => inner.set(name, this.variables++));
        const alternatives = this.alternatives(exists.formula, inner);
        const declared = new Set(exists.variables);
        inner.forEach((slot, name) => {
          if (!declared.has(name) && !names.has(name)) names.set(name, slot);
        });
        return alternatives;
      },
      Atom: conjunction,
      Frame: conjunction,
      Member: conjunction,
      Equal: conjunction,
      Test: conjunction,
    });
  }

  #product(parts: ReadonlyArray<Alternatives>): Alternatives {
    // Parts without a choice are joined at once: a long conjunction is common.
    const fixed = parts.flatMap((part) => (part.length === 1 ? (part[0] ?? []) : []));
    return parts
      .filter((part) => part.length !== 1)
      .reduce(
        (product: Alternatives, part) => {
          const size =
            product.reduce((sum, left) => sum + left.length * part.length, 0) +
            part.reduce((sum, right) => sum + right.length * product.length, 0);
          if (size > MAX_CONJUNCTS || product.length * part.length > MAX_CONJUNCTS)
            return reject('A rule has too many alternatives');
          return product.flatMap((left) => part.map((right) => [...left, ...right]));
        },
        [fixed],
      );
  }

  /** The facts a formula is about. */
  facts(
    formula: Extract<Formula, { _tag: 'Atom' | 'Frame' | 'Member' }>,
    operand: (expression: Expression) => Operand,
  ): ReadonlyArray<Conclude> {
    const { triples } = this.#compiler;
    return Match.valueTags(formula, {
      Atom: ({ args, predicate }) => [
        { relation: this.#compiler.relation(predicate, args.length), args: args.map(operand) },
      ],
      Member: (member) => [
        {
          relation: triples,
          args: [
            operand(member.instance),
            this.#compiler.constant({ _tag: 'Constant', term: rdf.type }),
            operand(member.class),
          ],
        },
      ],
      Frame: (frame) => {
        const object = operand(frame.object);
        return frame.slots.map(({ key, value }) => ({
          relation: triples,
          args: [object, operand(key), operand(value)],
        }));
      },
    });
  }

  #conjunct(
    formula: Single,
    operand: (expression: Expression) => Operand,
    add: (conjunct: Conjunct) => void,
  ): void {
    if (Predicate.isTagged(formula, 'Equal')) {
      add({ _tag: 'Equal', left: operand(formula.left), right: operand(formula.right) });
    } else if (Predicate.isTagged(formula, 'Test')) {
      const { value } = formula.predicate;
      const args = formula.args.map(operand);
      const [first, second] = args;
      const isPair = args.length === 2 && first !== undefined && second !== undefined;
      if (value === IRI_STRING && isPair) add({ _tag: 'IriString', iri: first, text: second });
      else if (value === LIST_CONTAINS && isPair) add({ _tag: 'Item', list: first, item: second });
      else add({ _tag: 'Test', builtIn: known(predicateOf(value), value, args), args });
    } else {
      this.facts(formula, operand).forEach((fact) => add({ _tag: 'Scan', ...fact }));
    }
  }

  /** The operand for an expression; what it takes to compute it is passed to `add`. */
  operand(
    expression: Expression,
    names: Map<string, number>,
    add: (conjunct: Conjunct) => void,
  ): Operand {
    const all = (expressions: ReadonlyArray<Expression>) =>
      expressions.map((each) => this.operand(each, names, add));
    return Match.valueTags(expression, {
      Variable: ({ name }) => this.#variable(names, name),
      List: (list) => {
        const items = all(list.items);
        const values = items.flatMap((item) => (Predicate.isNumber(item) ? [] : [item]));
        return values.length === items.length
          ? this.#compiler.list(values)
          : this.#call(MAKE_LIST, items, add);
      },
      Call: (call) => this.#call(call.function.value, all(call.args), add),
      Constant: (constant) => this.#compiler.constant(constant),
      Local: (constant) => this.#compiler.constant(constant),
    });
  }

  #call(name: string, args: ReadonlyArray<Operand>, add: (conjunct: Conjunct) => void): Operand {
    const result = this.variables++;
    add({ _tag: 'Call', builtIn: known(functionOf(name), name, args), args, result });
    return result;
  }
}

const known = <A>(
  builtIn: Option.Option<BuiltInOf<A>>,
  name: string,
  args: ReadonlyArray<Operand>,
): BuiltInOf<A> => {
  const found = Option.getOrElse(builtIn, () => reject(`<${name}> is not a built-in`));
  const [fewest, most] = found.arity;
  return args.length >= fewest && args.length <= most
    ? found
    : reject(`<${name}> can't be given ${args.length} arguments`);
};

/**
 * Which facts a step looks through: all of them, those of the last round, or
 * those that were known before it.
 *
 * @internal
 */
export type Range = 'All' | 'New' | 'Old';

/** @internal */
export type Step =
  | {
      readonly _tag: 'Scan';
      readonly relation: Relation;
      readonly range: Range;
      /** The places with a value at hand. */
      readonly places: ReadonlyArray<number>;
      readonly values: ReadonlyArray<Operand>;
      /** The places that give a variable its value, and that repeat one that did. */
      readonly binds: ReadonlyArray<readonly [place: number, variable: number]>;
      readonly repeats: ReadonlyArray<readonly [place: number, variable: number]>;
    }
  | {
      readonly _tag: 'Call';
      readonly builtIn: BuiltInOf<Value>;
      readonly args: ReadonlyArray<Operand>;
      readonly result: Operand;
      readonly isBound: boolean;
    }
  | {
      readonly _tag: 'Test';
      readonly builtIn: BuiltInOf<boolean>;
      readonly args: ReadonlyArray<Operand>;
    }
  | { readonly _tag: 'Same'; readonly left: Operand; readonly right: Operand }
  | { readonly _tag: 'Copy'; readonly from: Operand; readonly variable: number }
  | { readonly _tag: 'Items'; readonly list: Operand; readonly variable: number }
  | { readonly _tag: 'Contains'; readonly list: Operand; readonly item: Operand };

type Scan = Extract<Conjunct, { _tag: 'Scan' }>;

const isScan = (conjunct: Conjunct): conjunct is Scan => Predicate.isTagged(conjunct, 'Scan');

/** The steps of one clause, as they are put in order. */
class Plan {
  readonly steps: Array<Step> = [];
  readonly #bound = new Set<number>();

  isBound(operand: Operand): boolean {
    return !Predicate.isNumber(operand) || this.#bound.has(operand);
  }

  scan({ relation, args }: Scan, range: Range): void {
    const places: Array<number> = [];
    const values: Array<Operand> = [];
    const binds: Array<readonly [number, number]> = [];
    const repeats: Array<readonly [number, number]> = [];
    const own = new Set<number>();
    args.forEach((operand, place) => {
      if (!Predicate.isNumber(operand) || this.#bound.has(operand)) {
        places.push(place);
        values.push(operand);
      } else if (own.has(operand)) {
        repeats.push([place, operand]);
      } else {
        own.add(operand);
        binds.push([place, operand]);
      }
    });
    own.forEach((variable) => this.#bound.add(variable));
    this.steps.push({ _tag: 'Scan', relation, range, places, values, binds, repeats });
  }

  /** Gives `to` the value of `from`, or compares them if it has one. False if `from` has none. */
  #copy(from: Operand, to: Operand): boolean {
    if (!this.isBound(from)) return false;
    if (!Predicate.isNumber(to) || this.#bound.has(to)) {
      this.steps.push({ _tag: 'Same', left: from, right: to });
    } else {
      this.#bound.add(to);
      this.steps.push({ _tag: 'Copy', from, variable: to });
    }
    return true;
  }

  #call(builtIn: BuiltInOf<Value>, args: ReadonlyArray<Operand>, result: Operand): boolean {
    if (!args.every((operand) => this.isBound(operand))) return false;
    this.steps.push({ _tag: 'Call', builtIn, args, result, isBound: this.isBound(result) });
    if (Predicate.isNumber(result)) this.#bound.add(result);
    return true;
  }

  /** Adds the step for a conjunct that looks nothing up. False if it needs values not at hand yet. */
  compute(conjunct: Exclude<Conjunct, Scan>): boolean {
    return Match.valueTags(conjunct, {
      Equal: ({ left, right }) => this.#copy(left, right) || this.#copy(right, left),
      Call: ({ args, builtIn, result }) => this.#call(builtIn, args, result),
      IriString: ({ iri, text }) =>
        this.#call(iriOfString, [text], iri) || this.#call(stringOfIri, [iri], text),
      Item: ({ item, list }) => {
        if (!this.isBound(list)) return false;
        if (!Predicate.isNumber(item) || this.#bound.has(item)) {
          this.steps.push({ _tag: 'Contains', list, item });
        } else {
          this.#bound.add(item);
          this.steps.push({ _tag: 'Items', list, variable: item });
        }
        return true;
      },
      Test: (test) => {
        if (!test.args.every((operand) => this.isBound(operand))) return false;
        this.steps.push(test);
        return true;
      },
    });
  }

  /** How far the values at hand narrow a lookup down. */
  selectivity({ args }: Scan): number {
    const joined = args.some((operand) => Predicate.isNumber(operand) && this.#bound.has(operand));
    const given = args.filter((operand) => this.isBound(operand)).length;
    return (joined ? 1000 : 0) + given - (args.length - given) / 1000;
  }
}

/**
 * Puts a clause's conjuncts in an order where each has the values it needs;
 * `None` if there is no such order, which makes the rule unsafe. With a
 * `fresh` conjunct, only solutions that use a fact of the last round there,
 * and older ones before it, are looked for.
 *
 * @internal
 */
export const planOf = (
  clause: Clause,
  fresh: Option.Option<number>,
): Option.Option<ReadonlyArray<Step>> => {
  const plan = new Plan();
  const scans: Array<readonly [Scan, Range]> = [];
  const others: Array<Exclude<Conjunct, Scan>> = [];
  clause.body.forEach((conjunct, index) => {
    if (!isScan(conjunct)) others.push(conjunct);
    else if (Option.contains(fresh, index)) plan.scan(conjunct, 'New');
    else
      scans.push([conjunct, Option.exists(fresh, (position) => index < position) ? 'Old' : 'All']);
  });
  let rest: ReadonlyArray<Exclude<Conjunct, Scan>> = others;
  for (;;) {
    const waiting = rest.filter((conjunct) => !plan.compute(conjunct));
    const progressed = waiting.length < rest.length;
    rest = waiting;
    if (progressed) continue;
    const best = Array.reduce(scans, 0, (chosen, [scan], index) => {
      const current = scans[chosen];
      return current !== undefined && plan.selectivity(scan) > plan.selectivity(current[0])
        ? index
        : chosen;
    });
    const [next] = scans.splice(best, 1);
    if (next === undefined) break;
    plan.scan(...next);
  }
  const isSafe =
    Array.isReadonlyArrayEmpty(rest) &&
    clause.head.every(({ args }) => args.every((operand) => plan.isBound(operand)));
  return isSafe ? Option.some(plan.steps) : Option.none();
};

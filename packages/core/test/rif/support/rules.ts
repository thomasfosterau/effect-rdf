/** Short names for writing rules in tests. */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import { Dataset, Term } from '@thomasfosterau/effect-rdf';
import { Combination, Document, Reasoner } from '@thomasfosterau/effect-rdf/rif';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';

const { Expression, Formula } = Document;

const BUILT_IN = 'http://www.w3.org/2007/rif-builtin';

export const iri = (name: string): Document.Constant =>
  Expression.Constant({ term: Term.namedNode(`urn:${name}`) });

export const constant = (term: Document.Constant['term']): Document.Constant =>
  Expression.Constant({ term });

export const xsd = (name: string): Term.NamedNode =>
  Term.namedNode(`http://www.w3.org/2001/XMLSchema#${name}`);

export const typed = (value: string | number, datatype = 'integer'): Document.Constant =>
  constant(Term.literal(`${value}`, xsd(datatype)));

export const text = (value: string): Document.Constant => constant(Term.literal(value));

export const local = (name: string): Document.Local => Expression.Local({ name });

/** A variable for `?x`, and otherwise the IRI `urn:x`. */
const named = (item: Document.Expression | string): Document.Expression => {
  if (!Predicate.isString(item)) return item;
  return item.startsWith('?') ? Expression.Variable({ name: item.slice(1) }) : iri(item);
};

type Items = ReadonlyArray<Document.Expression | string>;

export const list = (...items: Items): Document.List =>
  Expression.List({ items: items.map(named) });

export const call = (name: string, ...args: Items): Document.Call =>
  Expression.Call({
    function: Term.namedNode(`${BUILT_IN}-function#${name}`),
    args: args.map(named),
  });

export const test = (name: string, ...args: Items): Document.Test =>
  Formula.Test({
    predicate: Term.namedNode(`${BUILT_IN}-predicate#${name}`),
    args: args.map(named),
  });

export const atom = (predicate: string | Document.Local, ...args: Items): Document.Atom =>
  Formula.Atom({
    predicate: Predicate.isString(predicate) ? iri(predicate) : predicate,
    args: args.map(named),
  });

export const frame = (
  object: Document.Expression | string,
  key: Document.Expression | string,
  value: Document.Expression | string,
): Document.Frame =>
  Formula.Frame({ object: named(object), slots: [{ key: named(key), value: named(value) }] });

export const equal = (
  left: Document.Expression | string,
  right: Document.Expression | string,
): Document.Equal => Formula.Equal({ left: named(left), right: named(right) });

export const all = (...formulas: ReadonlyArray<Document.Formula>): Document.And =>
  Formula.And({ formulas });

export const any = (...formulas: ReadonlyArray<Document.Formula>): Document.Or =>
  Formula.Or({ formulas });

export const exists = (name: string, formula: Document.Formula): Document.Exists =>
  Formula.Exists({ variables: [name], formula });

export const rule = (
  head: Document.Conclusion,
  ...body: ReadonlyArray<Document.Formula>
): Document.Rule => ({ head: [head], body: all(...body) });

/** What follows from rules, and from graphs in Turtle under a profile. */
export const combine = (
  rules: ReadonlyArray<Document.Rule>,
  turtle: ReadonlyArray<string> = [],
  profile: string = Combination.profiles.Simple,
) =>
  Effect.gen(function* () {
    const graphs = yield* Effect.forEach(
      turtle,
      (graph) => Turtle.parse(`PREFIX : <urn:>\nPREFIX xsd: <${xsd('').value}>\n${graph}`),
      { concurrency: 1 },
    );
    return yield* Combination.make(
      [Document.make(rules)],
      graphs.map(({ dataset }) => ({ dataset, profile })),
    );
  });

const show = (answer: Reasoner.Answer): string => {
  if (!Term.isTerm(answer)) return `(${answer.map(show).join(' ')})`;
  return Match.valueTags(answer, {
    BlankNode: () => '_:',
    NamedNode: ({ value }) => value.replace(/^urn:/, ''),
    Literal: ({ value }) => value,
    Triple: ({ key }) => key,
  });
};

/** The solutions of a condition, each as `name=value …`, in order. */
export const solutions = (reasoner: Reasoner.Reasoner, condition: Document.Formula) =>
  Effect.map(reasoner.solutions(condition), (rows) =>
    Array.sort(
      rows.map((row) =>
        Array.sort(
          Record.toEntries(row).map(([name, answer]) => `${name}=${show(answer)}`),
          Order.String,
        ).join(' '),
      ),
      Order.String,
    ),
  );

/** The value of an expression, or `undefined` where it has none. */
export const valueOf = (expression: Document.Expression) =>
  Effect.gen(function* () {
    const reasoner = yield* Reasoner.make(yield* combine([]));
    const [answer] = yield* solutions(reasoner, equal('?it', expression));

    return answer?.slice('it='.length) ?? '(none)';
  });

export const holds = (condition: Document.Formula) =>
  Effect.flatMap(combine([]), (nothing) => Reasoner.entails(nothing, condition));

/** The sorted N-Quads lines of a dataset. */
export const lines = (dataset: Dataset.Dataset): ReadonlyArray<string> =>
  Array.sort(Dataset.toNQuads(dataset).trim().split('\n'), Order.String);

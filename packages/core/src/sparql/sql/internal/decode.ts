/** From the ids in the rows of a query to terms. */
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Term from '../../../Term.ts';
import * as B from '../../Bindings.ts';
import { Row } from '../../internal/row.ts';
import * as Store from '../../Store.ts';
import type { ComponentIds } from './encoding.ts';

/** A numeric cell. */
export const num = (value: unknown): number => (Predicate.isNumber(value) ? value : Number(value));
// The text columns come back as strings; a count or other numeric cell as a number (or a bigint);
// a missing cell is nullish and reads as the empty string.
export const str = (value: unknown): string =>
  Predicate.isString(value)
    ? value
    : Predicate.isNumber(value) || Predicate.isBigInt(value) || Predicate.isBoolean(value)
      ? `${value}`
      : '';

/** Terms by id. */
export type Terms = Map<number, Term.GroundTerm>;

/** The terms read for a query. A triple term waits in `triples` until its components are known. */
export interface DecodeState {
  readonly known: Terms;
  readonly triples: Map<number, ComponentIds>;
}

export const emptyTerms = (): Terms => new Map();

export const newState = (): DecodeState => ({ known: new Map(), triples: new Map() });

export const isResolved = (state: DecodeState, id: number): boolean =>
  state.known.has(id) || state.triples.has(id);

/** The ids not resolved yet, after taking from `cache` those that it has. */
export const unresolved = (
  state: DecodeState,
  ids: Iterable<number>,
  cache: Terms,
): ReadonlyArray<number> => {
  const missing = new Set<number>();
  for (const id of ids) {
    if (isResolved(state, id)) continue;
    const cached = cache.get(id);
    if (cached === undefined) missing.add(id);
    else state.known.set(id, cached);
  }
  return Array.from(missing);
};

/**
 * The term with id `id` of a complete decode state: every id is known, so a
 * missing one is a defect.
 */
export const termOf = (state: DecodeState, id: number): Term.GroundTerm => {
  const known = state.known.get(id);
  if (known !== undefined) return known;
  const components = state.triples.get(id);
  if (components === undefined) throw new Store.StoreError({ message: `Unknown term id ${id}` });
  const [subject, predicate, object] = components;
  const triple = Term.triple(
    termAs(state, subject, isSubject, 'subject'),
    termAs(state, predicate, Term.isNamedNode, 'predicate'),
    termOf(state, object),
  );
  state.known.set(id, triple);
  return triple;
};

/**
 * The term with id `id`, which the store only ever wrote in a position of
 * kind `T` (so another kind is a defect).
 */
export const termAs = <T extends Term.GroundTerm>(
  state: DecodeState,
  id: number,
  is: Predicate.Refinement<Term.GroundTerm, T>,
  position: string,
): T => {
  const groundTerm = termOf(state, id);
  if (is(groundTerm)) return groundTerm;
  throw new Store.StoreError({ message: `Term id ${id} cannot be a ${position}` });
};

// A ground term is a subject unless it is a literal, and a graph name unless it is also not a
// triple term (the fewest checks, as these run for every decoded quad).
export const isSubject = (groundTerm: Term.GroundTerm): groundTerm is Term.Subject =>
  !Term.isLiteral(groundTerm);

export const isGraphName = (
  groundTerm: Term.GroundTerm,
): groundTerm is Term.NamedNode | Term.BlankNode =>
  !Term.isLiteral(groundTerm) && !Term.isTriple(groundTerm);

const INTEGER = Term.namedNode('http://www.w3.org/2001/XMLSchema#integer');

/** Where a term goes once its id is decoded. */
interface Hole {
  readonly terms: Array<Term.GroundTerm>;
  readonly index: number;
  readonly id: number;
}

/** Solutions, some of whose terms are still to be read. */
export interface Solutions {
  readonly solutions: ReadonlyArray<B.Bindings>;
  readonly holes: ReadonlyArray<Hole>;
}

/** What stands in a solution for a term that has not been read. */
const UNREAD = Term.namedNode('');

/** The variables of the rows that bind the same columns, which share one array of names. */
const namesBy = (names: ReadonlyArray<string>) => {
  const shared = new Map<string, ReadonlyArray<string>>();
  return (row: ReadonlyArray<unknown>, bound: number): ReadonlyArray<string> => {
    if (bound === names.length) return names;
    const key = row.map((value) => (Predicate.isNullish(value) ? '0' : '1')).join('');
    const found = shared.get(key);
    if (found !== undefined) return found;
    const some = names.filter((_, index) => !Predicate.isNullish(row[index]));
    shared.set(key, some);
    return some;
  };
};

/**
 * The solutions in the rows of a query, one term id (or integer) in each
 * column, `NULL` for an unbound variable.
 */
export const solutionsOf = (
  columns: ReadonlyArray<{ readonly variable: string; readonly type: 'id' | 'int' }>,
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
  lookup: (id: number) => Option.Option<Term.GroundTerm>,
): Solutions => {
  const namesFor = namesBy(columns.map((column) => column.variable));
  const holes: Array<Hole> = [];
  const solutions = rows.map((row) => {
    const terms: Array<Term.GroundTerm> = [];
    columns.forEach((column, at) => {
      const value = row[at];
      if (Predicate.isNullish(value)) return;
      if (column.type === 'int') {
        terms.push(new Term.Literal(str(value), INTEGER));
        return;
      }
      const id = num(value);
      const found = lookup(id);
      if (Option.isNone(found)) holes.push({ terms, index: terms.length, id });
      terms.push(Option.getOrElse(found, () => UNREAD));
    });
    return new B.Bindings(new Row(namesFor(row, terms.length), terms));
  });
  return { solutions, holes };
};

export const fill = (holes: ReadonlyArray<Hole>, state: DecodeState): void => {
  for (const { terms, index, id } of holes) terms[index] = termOf(state, id);
};

/**
 * Result comparison for the conformance tests: result sets are compared up
 * to blank node renaming (by encoding them as RDF graphs and using graph
 * isomorphism), optionally respecting order.
 */
import * as Array from 'effect/Array';
import * as Iterable from 'effect/Iterable';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import { Dataset, Isomorphism, Term, Xsd } from '@thomasfosterau/effect-rdf';
import type { Bindings } from '../../../src/sparql/Bindings.ts';
import * as B from '../../../src/sparql/Bindings.ts';
import type * as Results from '../../../src/sparql/Results.ts';

const RS = 'http://www.w3.org/2001/sw/DataAccess/tests/result-set#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

/** Numeric literals are compared by value (canonical form). */
export const normalize = (groundTerm: Term.GroundTerm): Term.GroundTerm =>
  Term.isLiteral(groundTerm) && Xsd.isNumericDatatype(groundTerm.datatype.value)
    ? Xsd.canonicalize(groundTerm)
    : groundTerm;

// Makes every encoded row's blank node label unique.
let encoded = 0;

/** Encodes solutions as a graph: one fresh blank node per row. */
const encode = (bindings: ReadonlyArray<Bindings>, ordered: boolean): Dataset.Dataset => {
  const quads: Array<Term.Quad> = [];
  bindings.forEach((binding, index) => {
    const row = Term.blankNode(`row${index}_${encoded++}`);
    quads.push(
      Term.quad(row, Term.namedNode('urn:row'), Term.literal(ordered ? String(index) : 'x')),
    );
    Iterable.forEach(binding, ([key, value]) =>
      quads.push(Term.quad(row, Term.namedNode(`urn:var:${key}`), normalize(value))),
    );
  });
  return Dataset.fromIterable(quads);
};

const dedupeBindings = (bs: ReadonlyArray<Bindings>) => {
  const seen = MutableHashMap.empty<string, Bindings>();
  bs.forEach((bindings) => MutableHashMap.set(seen, bindings.key, bindings));
  return globalThis.Array.from(MutableHashMap.values(seen));
};

export const sameResults = (
  actual: ReadonlyArray<Bindings>,
  expected: ReadonlyArray<Bindings>,
  options: { readonly ordered?: boolean; readonly lax?: boolean } = {},
): boolean => {
  if (options.lax) {
    return sameResults(dedupeBindings(actual), dedupeBindings(expected));
  }
  if (actual.length !== expected.length) return false;
  return Isomorphism.isomorphic(
    encode(actual, options.ordered ?? false),
    encode(expected, options.ordered ?? false),
  );
};

/** A literal's value (`rs:resultVariable`, `rs:variable` and `rs:index` values are literals). */
const literalValue = (option: Option.Option<Term.Term>): string =>
  Option.match(Option.filter(option, Term.isLiteral), {
    onNone: () => '',
    onSome: (literal) => literal.value,
  });

/** Reads a result set (or boolean) encoded with the `rs:` vocabulary. */
export const fromRdf = (quads: ReadonlyArray<Term.Quad>): Option.Option<Results.ParsedResult> => {
  const bySubject = MutableHashMap.empty<string, Array<Term.Quad>>();
  quads.forEach((quad) =>
    Option.match(MutableHashMap.get(bySubject, quad.subject.key), {
      onNone: () => MutableHashMap.set(bySubject, quad.subject.key, [quad]),
      onSome: (lower) => lower.push(quad),
    }),
  );
  const objects = (term: Term.Term, path: string) =>
    Option.getOrElse(MutableHashMap.get(bySubject, term.key), () => [])
      .filter((quad) => quad.predicate.value === path)
      .map((quad) => quad.object);
  const rs = quads.find(
    (quad) => quad.predicate.value === `${RDF}type` && quad.object.key === `<${RS}ResultSet>`,
  )?.subject;
  if (rs === undefined) return Option.none();
  const bool = objects(rs, `${RS}boolean`)[0];
  if (Term.isLiteral(bool)) return Option.some({ _tag: 'Boolean', value: bool.value === 'true' });
  const variables = objects(rs, `${RS}resultVariable`).map((value) =>
    literalValue(Option.some(value)),
  );
  const solutions = objects(rs, `${RS}solution`).map((sol) => {
    const index = objects(sol, `${RS}index`)[0];
    const bindings = B.fromEntries(
      objects(sol, `${RS}binding`).map(
        (other) =>
          [
            literalValue(Array.head(objects(other, `${RS}variable`))),
            objects(other, `${RS}value`)[0],
          ] as const,
      ),
    );
    return { index: index === undefined ? 0 : Number(literalValue(Option.some(index))), bindings };
  });
  const ordered = Array.sort(
    solutions,
    Order.mapInput(Order.Number, (state: (typeof solutions)[number]) => state.index),
  );
  return Option.some({
    _tag: 'ResultSet',
    variables,
    bindings: ordered.map((state) => state.bindings),
  });
};

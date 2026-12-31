import { describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Order from 'effect/Order';
import { Term, Xsd } from '@thomasfosterau/effect-rdf';
import { compareCodepoints, compareTerms, numLiteral } from '../../src/sparql/internal/values.ts';

const xsd = (local: string) => Term.namedNode(`http://www.w3.org/2001/XMLSchema#${local}`);
const lit = (value: string, local: string) => Term.literal(value, xsd(local));
const byOrderBy = Order.make<Term.Term>((left, right) => {
  const compareTermsValue = compareTerms(left, right);
  return compareTermsValue < 0 ? -1 : compareTermsValue > 0 ? 1 : 0;
});
const sorted = (xs: ReadonlyArray<Term.Term>) =>
  Array.map(Array.sort(xs, byOrderBy), (term) => term.key);

describe('ORDER BY over literals', () => {
  it('is the same order whatever the input order, with numerics by value', () => {
    const terms = [
      lit('1', 'integer'),
      lit('2.0', 'decimal'),
      lit('P1D', 'duration'),
      lit('2000', 'gYear'),
      lit('abc', 'integer'),
      lit('NaN', 'double'),
      lit('0.5', 'float'),
      Term.literal('a'),
      Term.literal('a', 'en'),
    ];
    const expected = sorted(terms);
    const rotations = Array.map(terms, (_, index) =>
      Array.appendAll(terms.slice(index), terms.slice(0, index)),
    );
    expect(rotations.map(sorted)).toEqual(rotations.map(() => expected));
    const numbers = expected.filter((key) => /#(integer|decimal|float|double)>$/.test(key));
    expect(numbers).toEqual([
      '"NaN"^^<http://www.w3.org/2001/XMLSchema#double>',
      '"0.5"^^<http://www.w3.org/2001/XMLSchema#float>',
      '"1"^^<http://www.w3.org/2001/XMLSchema#integer>',
      '"2.0"^^<http://www.w3.org/2001/XMLSchema#decimal>',
      '"abc"^^<http://www.w3.org/2001/XMLSchema#integer>',
    ]);
  });
});

describe('xsd:float canonical form', () => {
  it('uses the shortest decimal that rounds to the float', () => {
    expect(Xsd.float(0.1).value).toBe('1.0E-1');
    expect(Xsd.float(3.3).value).toBe('3.3E0');
    expect(Xsd.canonicalFloat(16777217)).toBe('1.6777216E7');
    expect(numLiteral({ kind: 2, v: Math.fround(0.1) }).value).toBe('1.0E-1');
    expect(Xsd.canonicalFloat(Number.NEGATIVE_INFINITY)).toBe('-INF');
  });
});

describe('compareCodepoints', () => {
  it('orders by code point, not UTF-16 unit, when surrogates are involved', () => {
    // U+FFFF sorts before U+1F600, though its UTF-16 unit is larger than 0xD83D.
    expect(compareCodepoints('a\uFFFF', 'a\u{1F600}')).toBe(-1);
    expect(compareCodepoints('a\u{1F600}', 'a\uFFFF')).toBe(1);
    expect(compareCodepoints('\u{1F600}', '\u{1F600}b')).toBe(-1);
    expect(compareCodepoints('\u{1F601}', '\u{1F600}')).toBe(1);
    expect(compareCodepoints('b', 'a')).toBe(1);
  });
});

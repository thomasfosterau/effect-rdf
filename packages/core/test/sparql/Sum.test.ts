import { describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Result from 'effect/Result';
import { Term, Xsd } from '@thomasfosterau/effect-rdf';
import {
  arithmetic,
  catchEvalFailure,
  mean,
  numLiteral,
  sum,
} from '../../src/sparql/internal/values.ts';

const lit = (value: string, local: string) =>
  Term.literal(value, Term.namedNode(`http://www.w3.org/2001/XMLSchema#${local}`));
const zero = numLiteral({ kind: 0, v: 0n });

/** The sum as the specification defines it: one addition after another. */
const oneByOne = (terms: ReadonlyArray<Term.Literal>) =>
  terms.reduce((total, term) => arithmetic('+', total, term), zero);

describe('the sum of literals', () => {
  it('is exact past the safe integers, for integers and decimals', () => {
    expect(sum(Array.replicate(lit('999999999999999', 'integer'), 1000)).value).toBe(
      '999999999999999000',
    );
    expect(sum(Array.replicate(lit('-99999999999.999', 'decimal'), 1_000_000)).value).toBe(
      '-99999999999999000.0',
    );
    expect(sum([lit('0.1', 'decimal'), lit('0.2', 'decimal')]).value).toBe('0.3');
  });

  it('reads every digit of a decimal, wherever the point is', () => {
    const digits = ['99999999999999', '12345678901234', '10000000000001', '90071992547409'];
    const decimals = digits.flatMap((text) =>
      Array.makeBy(13, (index) => `${text.slice(0, index + 1)}.${text.slice(index + 1)}`),
    );
    // Each alone, in canonical form: what was read
    expect(decimals.map((text) => sum([lit(text, 'decimal')]).value)).toEqual(
      decimals.map((text) => Xsd.canonicalize(lit(text, 'decimal')).value),
    );
  });

  it('is a decimal once one member is', () => {
    expect(sum([lit('1', 'integer'), lit('2', 'decimal')])).toEqual(lit('3.0', 'decimal'));
    expect(sum([])).toEqual(lit('0', 'integer'));
  });

  it('is that of adding one after another, in every datatype and order', () => {
    const terms = [
      lit('7', 'integer'),
      lit('-12', 'integer'),
      lit('-0', 'integer'),
      lit('+5', 'integer'),
      lit('123456789012345678901', 'integer'),
      lit('3', 'byte'),
      lit('0.1', 'decimal'),
      lit('-2.50', 'decimal'),
      lit('.5', 'decimal'),
      lit('4.', 'decimal'),
      lit('0.1', 'float'),
      lit('1e16', 'double'),
      lit('0.1', 'double'),
      lit('-1.5E-3', 'double'),
    ];
    Array.forEach(terms, (_, start) => {
      const rotated = Array.appendAll(terms.slice(start), terms.slice(0, start));
      Array.forEach(rotated, (__, end) => {
        const members = rotated.slice(0, end + 1);
        expect(sum(members)).toEqual(oneByOne(members));
        expect(mean(members)).toEqual(
          arithmetic('/', oneByOne(members), lit(String(members.length), 'integer')),
        );
      });
    });
    expect(sum([lit('1', 'double'), lit('INF', 'double')]).value).toBe('INF');
  });

  it('is an error if a member is no number', () => {
    const bad = [
      lit('', 'integer'),
      lit('-', 'integer'),
      lit('1.5', 'integer'),
      lit('1.2.3', 'decimal'),
      lit('.', 'decimal'),
      lit('1e5', 'decimal'),
      lit('0x10', 'double'),
      lit('5', 'string'),
      Term.namedNode('urn:a'),
    ];
    const failures = bad.map((term) =>
      Result.isFailure(catchEvalFailure(() => sum([lit('1', 'integer'), term]))),
    );
    expect(failures).toEqual(bad.map(() => true));
  });
});

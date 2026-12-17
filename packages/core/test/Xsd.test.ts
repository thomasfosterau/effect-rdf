import { describe, expect, it } from '@effect/vitest';
import * as Predicate from 'effect/Predicate';
import { Term, Vocab, Xsd } from '../src/index.ts';

const { xsd } = Vocab;

describe('Xsd', () => {
  it('validates lexical forms', () => {
    expect(Xsd.isValidLexical(xsd.integer.value, '-42')).toBe(true);
    expect(Xsd.isValidLexical(xsd.integer.value, '4.2')).toBe(false);
    expect(Xsd.isValidLexical(xsd.byte.value, '128')).toBe(false);
    expect(Xsd.isValidLexical(xsd.date.value, '2024-02-30')).toBe(false);
    expect(Xsd.isValidLexical(xsd.dateTime.value, '2024-02-29T12:00:00Z')).toBe(true);
    expect(Xsd.isValidLexical(xsd.boolean.value, 'yes')).toBe(false);
    expect(Xsd.isValidLexical(xsd.duration.value, 'P1Y2M3DT4H5M6.5S')).toBe(true);
    expect(Xsd.isValidLexical(xsd.duration.value, 'P')).toBe(false);
  });

  it.each([
    ['base64Binary', 'AAAA', true],
    ['base64Binary', 'AA AA', true],
    ['base64Binary', 'AAAA ', false],
    ['base64Binary', 'AA==', true],
    ['base64Binary', 'AA= =', true],
    ['token', 'a\u00A0b', true],
    ['token', 'a  b', false],
    ['token', 'a\tb', false],
    ['Name', 'x:y', true],
    ['Name', 'a\u00D7b', false],
    ['NCName', 'a\u{10000}', true],
    ['NCName', 'x:y', false],
    ['NCName', '\u00F7', false],
    ['NMTOKEN', '-1:\u00B7', true],
    ['NMTOKEN', '\u2028', false],
  ])('checks xsd:%s %j against XSD 1.1 (%s)', (local, value, valid) => {
    expect(Xsd.isValidLexical(`http://www.w3.org/2001/XMLSchema#${local}`, value)).toBe(valid);
  });

  it('canonicalizes', () => {
    expect(Xsd.canonicalize(Term.literal('+007', xsd.integer)).value).toBe('7');
    expect(Xsd.canonicalize(Term.literal('1', xsd.boolean)).value).toBe('true');
    expect(Xsd.canonicalize(Term.literal('1.50', xsd.decimal)).value).toBe('1.5');
    expect(Xsd.canonicalize(Term.literal('100', xsd.double)).value).toBe('1.0E2');
    expect(Xsd.double(0.5).value).toBe('5.0E-1');
  });

  it('maps values', () => {
    expect(Xsd.toValue(Term.literal('12', xsd.int))).toEqual({ _tag: 'Integer', value: 12n });
    const dt = Xsd.toValue(Term.literal('2020-01-01T00:00:00+01:00', xsd.dateTime));
    // 2019-12-31T23:00:00Z
    expect(Predicate.isTagged(dt, 'DateTime') && dt.epochMillis).toBe(1_577_833_200_000);
    expect(Xsd.toValue(Term.literal('-P1DT1S', xsd.dayTimeDuration))).toEqual({
      _tag: 'Duration',
      months: 0,
      seconds: -86401,
    });
    expect(Xsd.fromJs(1.5).datatype.value).toBe(xsd.double.value);
    expect(Xsd.fromJs(3).key).toBe('"3"^^<http://www.w3.org/2001/XMLSchema#integer>');
  });
});

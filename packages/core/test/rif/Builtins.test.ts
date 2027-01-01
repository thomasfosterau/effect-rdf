/** What the W3C tests leave out of the built-ins: edge cases, and arguments that they can't take. */
import { assert, describe, it } from '@effect/vitest';
import { Term } from '@thomasfosterau/effect-rdf';
import type { Document } from '@thomasfosterau/effect-rdf/rif';
import * as Effect from 'effect/Effect';
import {
  all,
  call,
  constant,
  holds,
  list,
  test,
  text,
  typed,
  valueOf,
  xsd,
} from './support/rules.ts';

const tagged = (value: string, language: string) => constant(Term.literal(value, language));

const cast = (name: string, value: Document.Expression): Document.Call => ({
  _tag: 'Call',
  function: xsd(name),
  args: [value],
});

const numbers = list(...[0, 1, 2, 3, 4].map((count) => typed(count)));

describe('functions', () => {
  it.effect.each<readonly [string, Document.Expression, string]>([
    ['numeric-divide by zero', call('numeric-divide', typed(1), typed(0)), '(none)'],
    ['numeric-divide', call('numeric-divide', typed(1), typed(4)), '0.25'],
    ['numeric-integer-divide', call('numeric-integer-divide', typed(-7), typed(2)), '-3'],
    ['numeric-integer-mod', call('numeric-integer-mod', typed(-7), typed(2)), '-1'],
    [
      'numeric-multiply past 64 bits',
      call('numeric-multiply', typed('99999999999999999999'), typed('99999999999999999999')),
      '9999999999999999999800000000000000000001',
    ],
    ['numeric-add to a string', call('numeric-add', typed(1), text('1')), '(none)'],
    ['substring from before the start', call('substring', text('abc'), typed(0), typed(2)), 'a'],
    ['substring by characters', call('substring', text('😀b'), typed(2)), 'b'],
    ['string-length by characters', call('string-length', text('😀b')), '2'],
    ['iri-to-uri', call('iri-to-uri', text('http://e/é%20 x')), 'http://e/%C3%A9%20%20x'],
    ['encode-for-uri', call('encode-for-uri', text('a/é')), 'a%2F%C3%A9'],
    ['escape-html-uri', call('escape-html-uri', text('a b/é')), 'a b/%C3%A9'],
    ['replace with groups', call('replace', text('abcd'), text('(b)(c)'), text('$2$1')), 'acbd'],
    ['replace with a bad pattern', call('replace', text('a'), text('('), text('b')), '(none)'],
    ['PlainLiteral-length', call('PlainLiteral-length', tagged('😀b', 'en')), '2'],
    ['get from the end', call('get', numbers, typed(-1)), '4'],
    ['get past the end', call('get', numbers, typed(5)), '(none)'],
    ['sublist from the end', call('sublist', numbers, typed(-3), typed(-1)), '(2 3)'],
    ['sublist the wrong way round', call('sublist', numbers, typed(3), typed(1)), '()'],
    ['index-of', call('index-of', list('a', 'b', 'a'), 'a'), '(0 2)'],
    ['distinct-values by value', call('distinct-values', list(typed('1'), typed('01'))), '(1)'],
    ['except', call('except', numbers, list(typed(1), typed(3))), '(0 2 4)'],
    ['count of something else', call('count', text('a')), '(none)'],
  ])('%s', ([, expression, expected]) =>
    Effect.gen(function* () {
      assert.strictEqual(yield* valueOf(expression), expected);
    }),
  );
});

const dateTime = (value: string) => typed(value, 'dateTime');
const months = (value: string) => typed(value, 'yearMonthDuration');
const time = (value: string) => typed(value, 'dayTimeDuration');

const isLess = (left: string, right: string) =>
  holds(test('dateTime-less-than', dateTime(left), dateTime(right)));

describe('dates and times', () => {
  it.effect.each<readonly [string, Document.Expression, string]>([
    [
      'a month after the 31st ends with the next month',
      call('add-yearMonthDuration-to-date', typed('2024-01-31', 'date'), months('P1M')),
      '2024-02-29',
    ],
    [
      'a month before the turn of the year',
      call('subtract-yearMonthDuration-from-date', typed('2024-01-15', 'date'), months('P1M')),
      '2023-12-15',
    ],
    [
      'a duration across midnight',
      call('add-dayTimeDuration-to-dateTime', dateTime('2023-12-31T23:30:00Z'), time('PT1H0.5S')),
      '2024-01-01T00:30:00.5Z',
    ],
    [
      'a time of day wraps round',
      call('subtract-dayTimeDuration-from-time', typed('01:00:00', 'time'), time('PT2H')),
      '23:00:00',
    ],
    [
      'moments in two timezones',
      call(
        'subtract-dateTimes',
        dateTime('2024-01-01T00:00:00+10:00'),
        dateTime('2024-01-01T00:00:00Z'),
      ),
      '-PT10H',
    ],
    [
      'a part is taken in the timezone of the moment',
      call('hours-from-dateTime', dateTime('2024-01-01T23:00:00-11:00')),
      '23',
    ],
    ['no timezone', call('timezone-from-dateTime', dateTime('2024-01-01T00:00:00')), '(none)'],
    [
      'half a month rounds up',
      call('multiply-yearMonthDuration', months('P1M'), typed('2.5', 'decimal')),
      'P3M',
    ],
    ['parts of a negative duration', call('minutes-from-duration', time('-PT90M')), '-30'],
    [
      'a duration divided by nothing',
      call('divide-dayTimeDuration', time('PT1H'), typed(0)),
      '(none)',
    ],
  ])('%s', ([, expression, expected]) =>
    Effect.gen(function* () {
      assert.strictEqual(yield* valueOf(expression), expected);
    }),
  );

  it.effect('are only ordered with and without a timezone when every timezone agrees', () =>
    Effect.gen(function* () {
      assert.isFalse(yield* isLess('2024-01-01T00:00:00', '2024-01-01T10:00:00Z'));
      assert.isTrue(yield* isLess('2024-01-01T00:00:00', '2024-01-02T00:00:00Z'));
    }),
  );
});

describe('casts', () => {
  it.effect.each<readonly [string, Document.Expression, string]>([
    [
      'a large double to integer',
      cast('integer', typed('1e20', 'double')),
      '100000000000000000000',
    ],
    ['text to token', cast('token', text('  a \n b ')), 'a b'],
    ['hexadecimal to base 64', cast('base64Binary', typed('ff00', 'hexBinary')), '/wA='],
    ['base 64 to hexadecimal', cast('hexBinary', typed('/wA=', 'base64Binary')), 'FF00'],
    ['a date to a moment', cast('dateTime', typed('2024-01-01', 'date')), '2024-01-01T00:00:00'],
    ['a moment to a date', cast('date', typed('2024-01-01T10:00:00Z', 'dateTime')), '2024-01-01Z'],
    ['text that does not fit', cast('integer', text('one')), '(none)'],
    [
      'one kind of duration to the other',
      cast('dayTimeDuration', typed('P1M', 'yearMonthDuration')),
      'PT0S',
    ],
    ['text to a time', cast('time', text('10:00:00')), '10:00:00'],
    ['a list', cast('string', list('a')), '(none)'],
  ])('%s', ([, expression, expected]) =>
    Effect.gen(function* () {
      assert.strictEqual(yield* valueOf(expression), expected);
    }),
  );
});

describe('predicates', () => {
  it.effect.each<readonly [string, Document.Formula, boolean]>([
    ['a guard sees values', test('is-literal-integer', typed('1.0', 'decimal')), true],
    ['a guard is false for an IRI', test('is-literal-integer', 'a'), false],
    ['a negative guard is false for an IRI too', test('is-literal-not-integer', 'a'), false],
    ['numbers of two types', test('numeric-equal', typed(1), typed('1e0', 'double')), true],
    ['a comparison of other things', test('numeric-not-equal', typed(1), text('a')), false],
    ['matches', test('matches', text('aXb'), text('^a.b$')), true],
    ['contains is not for lists', test('contains', list('a'), 'a'), false],
    ['a list in a list', test('list-contains', list('a', list('b')), list('b')), true],
    [
      'a language range',
      all(
        test('matches-language-range', tagged('a', 'en-AU'), text('en')),
        test('matches-language-range', tagged('a', 'en'), text('*')),
      ),
      true,
    ],
    [
      'a language range that skips subtags',
      test('matches-language-range', tagged('a', 'de-Latn-DE-1996'), text('de-*-DE')),
      true,
    ],
    [
      'a language range that would skip past an extension',
      test('matches-language-range', tagged('a', 'de-x-DE'), text('de-DE')),
      false,
    ],
    ['no language', test('matches-language-range', text('a'), text('*')), false],
  ])('%s', ([, condition, expected]) =>
    Effect.gen(function* () {
      assert.strictEqual(yield* holds(condition), expected);
    }),
  );
});

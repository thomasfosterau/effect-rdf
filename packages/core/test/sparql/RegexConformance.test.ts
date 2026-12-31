/**
 * The `fn:matches` and `fn:replace` tests of the QT4 XPath/XQuery suite
 * (`qt4cg/qt4tests`, `fn/`; `scripts/fetch-test-suites.sh`), run against
 * SPARQL's `REGEX` and `REPLACE`, which are defined as those functions. Tests
 * that only apply to XPath 4.0 are left out: SPARQL refers to 3.1 or earlier.
 * Skipped when the suite is not present.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@effect/vitest';
import { Xml } from '@thomasfosterau/effect-rdf/rdfxml';
import * as Array from 'effect/Array';
import * as HashSet from 'effect/HashSet';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as XPath from './support/xpath.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const suites = process.env['RDF_TEST_SUITES'] ?? path.resolve(here, '../../../../.test-suites');
const root = path.join(suites, 'qt4tests', 'fn');
const exists = fs.existsSync(root);

interface Reasons {
  readonly [name: string]: string;
}

/** Tests that say nothing about `REGEX` or `REPLACE`, or that the evaluator cannot read. */
const SKIPPED: Reasons = {
  'fn-matches-50': 'runs perl-tests.xml, which is run directly below',
  'fn-replace-11': 'passes an empty sequence, which SPARQL has no equivalent of',
  re00217: 'splits its input on an empty pattern, whose result depends on the XPath version',
  re00987: 'uses a FLWOR expression',
  'K2-ReplaceFunc-8': 'declares an XQuery function',
  'cbcl-fn-replace-001': 'uses conditional and range expressions',
  'cbcl-fn-replace-003': 'uses a for expression',
  'cbcl-fn-replace-004': 'uses a for expression',
  'cbcl-fn-replace-005': 'uses a for expression',
  'cbcl-matches-038': 'repeats an atom 2147483647 times, above the program size cap',
  // XML Schema 1.0 rejects these; 1.1 allows them, and the suite has a 1.1 version of each.
  'K2-MatchesFunc-16a': 'expects the hyphen rules of XML Schema 1.0',
  re00056: 'expects the hyphen rules of XML Schema 1.0',
  re00086: 'expects the hyphen rules of XML Schema 1.0',
  re00102a: 'expects the hyphen rules of XML Schema 1.0',
};

/**
 * Patterns XPath 3.1 rejects and the engine accepts on purpose, with the
 * meaning they have in JavaScript. Each must still be accepted.
 */
const EXTENSIONS: Reasons = {
  'JavaScript character escapes': `
    re00556 re00558 re00561 re00562 re00563 re00564 re00597 re00598 re00627 re00628 re00629
    re00630 re00631 re00632 re00633 re00634 re00635 re00636 re00637 re00638 re00741 re00786
    re00787 fn-replace-306 p1378 p1381 p1384 p1555 p1604 p1605 p1632 p1645 p1683`,
  'word boundaries, lookahead and named groups': `
    re00649 re00650 re00651 re00652 re00653 re00654 re00765 re00767 re00768 re00784 re00792
    re00807 re00808 re00809 re00810 re00811 re00812 re00939 re00940 re00941 re00970 re00978
    p1031 p1275 p1277`,
  'unescaped brackets and braces': `
    re00032 re00072 re00521 re00567 re00568 re00569 re00743 re00746 re00750 re00754 re00756
    re00757 re00761 re00762 re00763 re00764 re00804 re00906 re00907 re00908 re00910 re00911
    re00988 re00989 p114 p270 p271 p358 p429 p430 p620 p621 p622 p624 p625 p626 p653 p654 p894
    p895 p896 p897 p991 p1640 p1641 p1650 p1654 p1655 p1661 p1662 p1663 p1664 p1665 p1666 p1667
    p1668 p1669 p1670 p1671 p1672 p1673 p1674 p1675 p1676 p1677 p1678`,
  'a hyphen after a class escape': 'p888 p889 p890 p891',
  'JavaScript property names': 'p1658',
};
const extensions = HashSet.fromIterable(
  Record.values(EXTENSIONS).flatMap((names) => names.trim().split(/\s+/)),
);

const children = (el: Xml.Element, name?: string): ReadonlyArray<Xml.Element> =>
  el.children
    .filter((child): child is Xml.Element => Predicate.isTagged(child, 'Element'))
    .filter((child) => name === undefined || child.localName === name);

const text = (el: Xml.Element): string =>
  el.children.map((child) => (Predicate.isTagged(child, 'Text') ? child.value : '')).join('');

const attribute = (el: Xml.Element, name: string): Option.Option<string> =>
  Option.map(
    Array.findFirst(el.attributes, (attr) => attr.localName === name),
    (attr) => attr.value,
  );

const required = (el: Xml.Element, name: string): string =>
  Option.getOrElse(attribute(el, name), () => expect.fail(`no ${name} on <${el.localName}>`));

const read = (file: string): Xml.Element =>
  Result.getOrElse(Xml.parseResult(fs.readFileSync(path.join(root, file), 'utf8')), (error) =>
    expect.fail(`${file}: ${error.message}`),
  ).root;

/** Whether a `spec` dependency (`XP20 XP31`, `XP30+ XQ30+`) covers XPath or XQuery 3.1. */
const coversXPath31 = (value: string): boolean =>
  value.split(/\s+/).some((version) => /^X[PQ](?:31\+?|(?:10|20|30)\+)$/.test(version));

const applies = (test: Xml.Element): boolean =>
  children(test, 'dependency')
    .filter((dependency) => required(dependency, 'type') === 'spec')
    .every((dependency) => coversXPath31(required(dependency, 'value')));

/** A static or type error in the call itself (`matches("a", ())`), which SPARQL cannot write. */
const isCallError = (test: Xml.Element): boolean =>
  children(test, 'result')
    .flatMap((result) => children(result, 'error'))
    .some((error) => !required(error, 'code').startsWith('FORX'));

type Outcome = Result.Result<XPath.Value, string>;

const holds = (assertion: Xml.Element, outcome: Outcome): boolean => {
  const is = (expected: XPath.Value): boolean =>
    Result.isSuccess(outcome) &&
    outcome.success.length === expected.length &&
    outcome.success.every((item, index) => item === expected[index]);
  const isValueOf = (expression: string): boolean =>
    Result.match(XPath.compile(expression)(), { onFailure: () => false, onSuccess: is });
  return Match.value(assertion.localName).pipe(
    Match.when('any-of', () => children(assertion).some((child) => holds(child, outcome))),
    Match.when('error', () => Result.isFailure(outcome)),
    Match.when('assert-true', () => is([true])),
    Match.when('assert-false', () => is([false])),
    Match.when(
      'assert-type',
      () => text(assertion) === 'xs:boolean' && (is([true]) || is([false])),
    ),
    Match.when(
      'assert-string-value',
      () => Result.isSuccess(outcome) && outcome.success.join(' ') === text(assertion),
    ),
    Match.whenOr('assert-eq', 'assert-deep-eq', () => isValueOf(text(assertion))),
    Match.orElse((name) => expect.fail(`unknown assertion ${name}`)),
  );
};

const run = (test: Xml.Element): Outcome =>
  XPath.compile(children(test, 'test').map(text).join(''))();

const cases = (file: string) =>
  children(read(file), 'test-case')
    .filter((test) => applies(test) && !isCallError(test))
    .map((test) => ({ name: required(test, 'name'), test }));

describe.skipIf(!exists)('QT4 regular expression tests', () => {
  describe.each(['matches.xml', 'matches.re.xml', 'replace.xml'])('%s', (file) => {
    const all = exists ? cases(file) : [];

    it.each(all.filter(({ name }) => !(name in SKIPPED) && !HashSet.has(extensions, name)))(
      '$name',
      ({ test }) => {
        const outcome = run(test);
        const assertions = children(test, 'result').flatMap((result) => children(result));
        expect(
          Array.isReadonlyArrayNonEmpty(assertions) &&
            assertions.every((assertion) => holds(assertion, outcome)),
          `${children(test, 'test').map(text).join('')}\ngave ${String(outcome)}`,
        ).toBe(true);
      },
    );

    it('accepts the documented extensions', () => {
      const rejected = all.filter(
        ({ name, test }) => HashSet.has(extensions, name) && Result.isFailure(run(test)),
      );
      expect(rejected.map(({ name }) => name)).toEqual([]);
    });
  });

  // One pattern and input a row. `result` is y (matches), n (does not) or anything else for a
  // pattern XPath 3.1 rejects; `result40` is the same for XPath 4.0, which adds `\b`, lookahead
  // and named groups, so for those the engine may give that answer instead.
  describe('matches/perl-tests.xml', () => {
    const rows = exists
      ? children(read('matches/perl-tests.xml'), 'test').map((test) => ({
          id: required(test, 'id'),
          regex: required(test, 'regex'),
          input: required(test, 'input'),
          flags: Option.getOrElse(attribute(test, 'flags'), () => ''),
          expected: [required(test, 'result'), ...Option.toArray(attribute(test, 'result40'))].map(
            (result) => (result === 'y' || result === 'n' ? result : 'error'),
          ),
        }))
      : [];
    const answer = (row: (typeof rows)[number]): string =>
      Result.match(
        XPath.attempt(() => XPath.matches(row.input, row.regex, row.flags)),
        { onFailure: () => 'error', onSuccess: (matched) => (matched ? 'y' : 'n') },
      );

    it.each(rows.filter(({ id }) => !HashSet.has(extensions, id)))('$id: $regex', (row) => {
      expect(row.expected).toContain(answer(row));
    });

    it('accepts the documented extensions', () => {
      const rejected = rows.filter(
        (row) => HashSet.has(extensions, row.id) && answer(row) === 'error',
      );
      expect(rejected.map(({ id }) => id)).toEqual([]);
    });
  });
});

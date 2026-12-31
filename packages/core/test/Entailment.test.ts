import { describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import { Dataset, Entailment, Namespace, Rdfs, Term, Vocab } from '../src/index.ts';

const { rdf, rdfs, xsd } = Vocab;
const ex = Namespace.make('http://example.org/');
const node = Term.blankNode;
const lit = (value: string, datatype: Term.NamedNode) => new Term.Literal(value, datatype);
const graph = (...triples: ReadonlyArray<readonly [Term.Subject, Term.NamedNode, Term.Object]>) =>
  Dataset.fromIterable(triples.map((triple) => Term.quad(...triple)));
const states = (value: Term.Object) => graph([ex('a'), ex('p'), value]);

/** Whether two literals denote the same value. */
const same = (left: Term.Literal, right: Term.Literal) => {
  const forwards = Entailment.entails(states(left), states(right));
  expect(Entailment.entails(states(right), states(left))).toBe(forwards);
  return forwards;
};

describe('Entailment: values', () => {
  it.each([
    [xsd.decimal, '-00.50', xsd.decimal, '-.5'],
    [xsd.decimal, '-0.0', xsd.byte, '0'],
    [xsd.boolean, '1', xsd.boolean, 'true'],
    [xsd.token, 'a b', xsd.string, 'a b'],
    [xsd.hexBinary, 'ab', xsd.hexBinary, 'AB'],
    [xsd.duration, 'P1Y', xsd.yearMonthDuration, 'P12M'],
    [xsd.duration, 'P1DT0.50S', xsd.dayTimeDuration, 'PT24H0.5S'],
    [xsd.duration, '-P0M', xsd.duration, 'PT0S'],
    [xsd.dateTime, '2023-12-31T24:00:00Z', xsd.dateTimeStamp, '2024-01-01T00:00:00.0+00:00'],
    [xsd.dateTime, '2024-02-28T24:00:00', xsd.dateTime, '2024-02-29T00:00:00'],
    [xsd.dateTime, '-0001-12-31T24:00:00', xsd.dateTime, '0000-01-01T00:00:00'],
    [xsd.float, 'NaN', xsd.float, 'NaN'],
    [rdf.JSON, '{"b":[1.0,{}],"a":null}', rdf.JSON, ' {"a":null, "b":[1,{}]}'],
  ])('%s %s is %s %s', (left, first, right, second) => {
    expect(same(lit(first, left), lit(second, right))).toBe(true);
  });

  it.each([
    [xsd.float, '1', xsd.double, '1'],
    [xsd.double, '1', xsd.integer, '1'],
    [xsd.anyURI, 'a', xsd.string, 'a'],
    // Equal in XSD, but not identical.
    [xsd.dateTime, '2024-01-01T01:00:00+01:00', xsd.dateTime, '2024-01-01T00:00:00Z'],
    // Closer together than a millisecond, or a double, can tell.
    [xsd.dateTime, '2024-01-01T00:00:00.00000001Z', xsd.dateTime, '2024-01-01T00:00:00Z'],
    [xsd.decimal, '0.10000000000000000001', xsd.decimal, '0.1'],
    [rdf.JSON, '["1"]', rdf.JSON, '[1]'],
    [rdf.JSON, '["a,b"]', rdf.JSON, '["a","b"]'],
  ])('%s %s is not %s %s', (left, first, right, second) => {
    expect(same(lit(first, left), lit(second, right))).toBe(false);
  });

  it('keeps literals of unrecognised datatypes apart', () => {
    const options = { datatypes: [xsd.decimal] };
    const padded = states(lit('01', xsd.integer));
    expect(Entailment.entails(padded, states(lit('1', xsd.integer)), options)).toBe(false);
    expect(Entailment.entails(padded, padded, options)).toBe(true);
    expect(Entailment.inconsistencies(states(lit('x', xsd.integer)), options)).toEqual([]);
  });

  it('reads deeply nested JSON', () => {
    const deep = `${'['.repeat(5000)}1${']'.repeat(5000)}`;
    expect(same(lit(deep, rdf.JSON), lit(` ${deep}`, rdf.JSON))).toBe(true);
  });
});

describe('Entailment.entails', () => {
  it('derives through literals and blank properties, which a closure cannot state', () => {
    const premise = graph(
      [ex('a'), ex('p'), lit('5', xsd.byte)],
      [ex('p'), rdfs.range, ex('Small')],
      [ex('p'), rdfs.subPropertyOf, node('q')],
      [node('q'), rdfs.domain, ex('Thing')],
    );
    expect(
      Entailment.entails(
        premise,
        graph(
          [ex('a'), rdf.type, ex('Thing')],
          [ex('a'), ex('p'), node('v')],
          [node('v'), rdf.type, ex('Small')],
          [node('v'), rdf.type, xsd.integer],
          [node('v'), rdf.type, rdfs.Literal],
        ),
      ),
    ).toBe(true);
    expect(
      Entailment.entails(
        premise,
        graph([ex('a'), ex('p'), node('v')], [node('v'), rdf.type, xsd.negativeInteger]),
      ),
    ).toBe(false);
  });

  it('knows what holds of every graph', () => {
    const always = graph(
      [ex('unmentioned'), rdf.type, rdfs.Resource],
      [Term.namedNode(`${rdf.base}_7`), rdfs.subPropertyOf, rdfs.member],
      [xsd.integer, rdf.type, rdfs.Datatype],
      [node('n'), rdf.type, xsd.integer],
      [node('p'), rdf.type, rdfs.Proposition],
    );
    expect(Entailment.entails(Dataset.empty, always)).toBe(true);
    expect(Entailment.entails(Dataset.empty, always, { regime: 'RDF' })).toBe(false);
    expect(
      Entailment.entails(Dataset.empty, graph([node('n'), rdf.type, xsd.integer]), {
        regime: 'RDF',
      }),
    ).toBe(true);
  });

  it('derives RDFS classes only under RDFS', () => {
    const premise = graph(
      [ex('a'), rdf.type, ex('Dog')],
      [ex('Dog'), rdfs.subClassOf, ex('Animal')],
    );
    const conclusion = graph([ex('a'), rdf.type, ex('Animal')]);
    expect(Entailment.entails(premise, conclusion)).toBe(true);
    expect(Entailment.entails(premise, conclusion, { regime: 'RDF' })).toBe(false);
  });

  it('backtracks over blank nodes shared by triples, also in a triple term', () => {
    const premise = graph(
      [ex('a'), ex('p'), ex('x')],
      [ex('a'), ex('p'), ex('y')],
      [ex('y'), ex('q'), Term.triple(ex('y'), ex('r'), ex('z'))],
    );
    const conclusion = (inner: Term.Subject) =>
      graph(
        [ex('a'), ex('p'), node('n')],
        [node('n'), ex('q'), Term.triple(inner, ex('r'), node('o'))],
      );
    expect(Entailment.entails(premise, conclusion(node('n')), { regime: 'Simple' })).toBe(true);
    expect(Entailment.entails(premise, conclusion(node('o')), { regime: 'Simple' })).toBe(false);
  });

  it('does not take a blank node of the conclusion for one of the premise', () => {
    const premise = graph([node('x'), ex('p'), ex('one')], [node('y'), ex('p'), ex('two')]);
    expect(Entailment.entails(premise, graph([node('x'), ex('p'), ex('two')]))).toBe(true);
    expect(
      Entailment.entails(
        premise,
        graph([node('z'), ex('p'), ex('one')], [node('z'), ex('p'), ex('two')]),
      ),
    ).toBe(false);
  });
});

const declares = (sub: Term.NamedNode, sup: Term.NamedNode) =>
  Entailment.inconsistencies(graph([sub, rdfs.subClassOf, sup]));

/** An RDF list of 1000 equal items, its nodes labelled from `label`. */
const list = (label: string) =>
  Dataset.fromIterable(
    Array.makeBy(1000, (index) => index).flatMap((index) => [
      Term.quad(node(`${label}${index}`), rdf.first, ex('x')),
      Term.quad(
        node(`${label}${index}`),
        rdf.rest,
        index === 999 ? rdf.nil : node(`${label}${index + 1}`),
      ),
    ]),
  );

describe('Entailment: large conclusions', () => {
  it('matches a long list', () => {
    expect(Entailment.entails(list('a'), list('b'), { regime: 'Simple' })).toBe(true);
  }, 10_000);

  it('rules out a star with one impossible point before trying the others', () => {
    const points = Array.makeBy(30, (index) => index);
    const premise = graph(...points.map((index) => [ex('hub'), ex('p'), ex(`${index}`)] as const));
    const conclusion = graph(
      ...points.map((index) => [node('hub'), ex('p'), node(`${index}`)] as const),
      [node('hub'), ex('q'), node('none')],
    );
    expect(Entailment.entails(premise, conclusion)).toBe(false);
  });
});

describe('Entailment and Rdfs.closure', () => {
  it.prop(
    'a graph entails itself and its closure',
    { ds: Dataset.DatasetSchema },
    ({ ds }) =>
      Entailment.entails(ds, ds, { regime: 'Simple', datatypes: [] }) &&
      // Recognising no datatypes, few random graphs are inconsistent and so entail everything.
      Entailment.entails(ds, Rdfs.closure(ds), { datatypes: [] }) &&
      Entailment.entails(ds, Rdfs.closure(ds, { full: true })),
  );
});

describe('Entailment.inconsistencies', () => {
  it('reports each contradiction with the terms of the graph', () => {
    const five = lit('5', xsd.integer);
    const bad = lit('five', xsd.integer);
    expect(
      Entailment.inconsistencies(
        graph(
          [ex('a'), ex('p'), five],
          [ex('p'), rdfs.range, xsd.string],
          [ex('a'), ex('q'), Term.triple(ex('a'), ex('r'), bad)],
        ),
      ),
    ).toEqual([
      { _tag: 'IllTypedLiteral', literal: bad },
      { _tag: 'DatatypeClash', term: five, datatypes: [xsd.integer, xsd.string] },
    ]);
  });

  it('finds a node in two disjoint datatypes', () => {
    const both = (left: Term.NamedNode, right: Term.NamedNode) =>
      Entailment.inconsistencies(graph([node('n'), rdf.type, left], [node('n'), rdf.type, right]));
    expect(both(xsd.negativeInteger, xsd.unsignedByte)).toEqual([
      {
        _tag: 'DatatypeClash',
        term: node('n'),
        datatypes: [xsd.unsignedByte, xsd.negativeInteger],
      },
    ]);
    expect(both(xsd.nonPositiveInteger, xsd.unsignedByte)).toEqual([]);
    expect(both(xsd.yearMonthDuration, xsd.dayTimeDuration)).toEqual([]);
    expect(both(xsd.NMTOKEN, xsd.language)).toEqual([]);
  });

  it('checks declared subclasses of datatypes against their values', () => {
    expect(declares(xsd.byte, xsd.integer)).toEqual([]);
    expect(declares(xsd.integer, xsd.byte)).not.toEqual([]);
    expect(declares(xsd.dateTime, xsd.dateTimeStamp)).not.toEqual([]);
  });

  it('entails anything from a contradiction', () => {
    const premise = states(lit('five', xsd.integer));
    expect(Entailment.entails(premise, graph([ex('x'), ex('y'), ex('z')]))).toBe(true);
  });
});

describe('Rdfs.closure', () => {
  it('makes triple terms and what is reified propositions', () => {
    const term = Term.triple(ex('a'), ex('b'), ex('c'));
    const closed = Rdfs.closure(graph([ex('r'), rdf.reifies, term]), { full: true });
    expect(Dataset.has(closed, Term.quad(term, rdf.type, rdfs.Proposition))).toBe(true);
    expect(Dataset.has(closed, Term.quad(rdf.reifies, rdfs.range, rdfs.Proposition))).toBe(true);
  });
});

import { describe, expect, it, vi } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Equal from 'effect/Equal';
import * as Hash from 'effect/Hash';
import * as HashSet from 'effect/HashSet';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { Term } from '../src/index.ts';

const ex = (name: string) => Term.namedNode(`http://example.org/${name}`);

describe('Term', () => {
  it('equality and hashing', () => {
    const namedNode = Term.namedNode('http://example.org/a');
    expect(Equal.equals(namedNode, Term.namedNode('http://example.org/a'))).toBe(true);
    expect(HashSet.size(HashSet.make(namedNode, Term.namedNode('http://example.org/a')))).toBe(1);
    expect(namedNode.key).toBe('<http://example.org/a>');
  });
  it('literals', () => {
    expect(Term.literal('a"b\n').key).toBe('"a\\"b\\n"');
    expect(Term.literal('hi', 'EN').key).toBe('"hi"@en');
    // RDF 1.2 canonical N-Triples escapes U+FFFE and U+FFFF
    expect(Term.literal('\u0000\b\u007f￾￿').key).toBe('"\\u0000\\b\\u007F\\uFFFE\\uFFFF"');
    expect(Term.literal('hi', { language: 'ar', direction: 'rtl' }).key).toBe('"hi"@ar--rtl');
  });
  it('looks for blank nodes and variables in quads of another copy of the library', async () => {
    vi.resetModules();
    const { Term: Other } = await import('../src/index.ts');
    const iri = Other.namedNode('http://example.org/a');
    const blank = Other.quad(Other.blankNode('b'), iri, iri);
    const pattern = Object.assign(Other.quad(iri, iri, iri), { object: Other.variable('v') });
    expect(blank).not.toBeInstanceOf(Term.Quad);
    expect(Term.hasBlankNodes(blank)).toBe(true);
    expect(Term.isGround(blank)).toBe(true);
    expect(Term.isGround(pattern)).toBe(false);
  });
  it('mapTerms keeps a statement whose terms all map to themselves', () => {
    const inner = Term.triple(Term.blankNode('b'), ex('p'), ex('o'));
    const quad = Term.quad(ex('s'), ex('p'), inner, ex('g'));
    expect(Term.mapTerms(quad, (target) => target)).toBe(quad);
    expect(Term.mapTerms(inner, (target) => target)).toBe(inner);
    const renamed = Term.mapTerms(quad, (target) =>
      Term.isBlankNode(target) ? Term.blankNode('c') : target,
    );
    expect(renamed).not.toBe(quad);
    expect(renamed.key).toBe(
      '<http://example.org/s> <http://example.org/p> <<( _:c <http://example.org/p> <http://example.org/o> )>> <http://example.org/g>',
    );
    expect(renamed.subject).toBe(quad.subject);
  });

  it('triple terms', () => {
    const triple = Term.triple(Term.namedNode('s'), Term.namedNode('p'), Term.literal('o'));
    expect(triple.key).toBe('<<( <s> <p> "o" )>>');
    const quad = Term.quad(Term.blankNode('x'), Term.namedNode('p'), triple, Term.namedNode('g'));
    expect(quad.toString()).toBe('_:x <p> <<( <s> <p> "o" )>> <g> .');
  });
});

describe('Term instances', () => {
  const terms = [
    Term.variable('v'),
    Term.triple(Term.namedNode('s'), Term.namedNode('p'), Term.literal('o')),
    Term.literal('a', 'en'),
    Term.namedNode('b'),
    Term.namedNode('a'),
    Term.blankNode('x'),
    Term.defaultGraph,
  ];
  it('Order agrees with compare on every pair', () => {
    const disagreements = Array.flatMap(terms, (term) =>
      Array.filter(terms, (other) => Term.Order(term, other) !== Term.compare(term, other)),
    );
    expect(disagreements).toStrictEqual([]);
    expect(Array.sort(terms, Term.Order)[0]).toBe(Term.defaultGraph);
  });
  it('QuadOrder sorts by graph, then subject, predicate and object', () => {
    const namedNode = Term.namedNode('p');
    const quads = [
      Term.quad(Term.namedNode('b'), namedNode, Term.literal('1')),
      Term.quad(Term.namedNode('a'), namedNode, Term.literal('2'), Term.namedNode('g')),
      Term.quad(Term.namedNode('a'), namedNode, Term.literal('1')),
    ];
    expect(Array.sort(quads, Term.QuadOrder).map((quad) => quad.key)).toStrictEqual([
      '<a> <p> "1"',
      '<b> <p> "1"',
      '<a> <p> "2" <g>',
    ]);
  });
  it('Equivalence agrees with Equal', () => {
    expect(Term.Equivalence(Term.literal('a', 'EN'), Term.literal('a', 'en'))).toBe(true);
    expect(Term.Equivalence(Term.literal('a'), Term.namedNode('a'))).toBe(false);
    const quad = Term.quad(Term.namedNode('s'), Term.namedNode('p'), Term.literal('o'));
    expect(
      Term.QuadEquivalence(
        quad,
        Term.quad(Term.namedNode('s'), Term.namedNode('p'), Term.literal('o')),
      ),
    ).toBe(true);
    expect(
      Term.QuadEquivalence(
        quad,
        Term.quad(quad.subject, quad.predicate, quad.object, Term.namedNode('g')),
      ),
    ).toBe(false);
    expect(Array.dedupeWith(terms.concat(terms), Term.Equivalence)).toHaveLength(terms.length);
  });
});

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

// Raw constructor arguments, including the combinations RDF 1.2 rules out.
const LiteralArgs = Schema.Tuple([
  Schema.Literals(['x', 'y']),
  Schema.Literals([`${XSD}string`, `${XSD}integer`, `${RDF}langString`, `${RDF}dirLangString`]),
  Schema.Literals(['', 'en', 'ar']),
  Schema.UndefinedOr(Schema.Literals(['ltr', 'rtl'])),
]);

describe('Literal shapes', () => {
  const integer = Term.namedNode(`${XSD}integer`);
  const langString = Term.namedNode(`${RDF}langString`);
  const dirLangString = Term.namedNode(`${RDF}dirLangString`);

  it('normalises to one of the three RDF 1.2 shapes', () => {
    const tagged = new Term.Literal('x', integer, 'en');
    expect(tagged.datatype.value).toBe(`${RDF}langString`);
    expect(Equal.equals(tagged, Term.literal('x', 'en'))).toBe(true);
    expect(new Term.Literal('x', langString, 'ar', 'rtl').datatype.value).toBe(
      `${RDF}dirLangString`,
    );
    const noDirection = new Term.Literal('x', dirLangString, 'ar');
    expect(noDirection.datatype.value).toBe(`${RDF}langString`);
    expect(noDirection.key).toBe('"x"@ar');
    const untagged = new Term.Literal('x', Term.namedNode(`${XSD}string`), '', 'rtl');
    expect(untagged.direction).toEqual(Option.none());
    expect(Term.literal('x', langString).datatype.value).toBe(`${XSD}string`);
    expect(new Term.Literal('x', dirLangString).key).toBe('"x"');
  });

  it('keeps equal literals in one HashSet slot', () => {
    const set = HashSet.make(new Term.Literal('x', integer, 'en'), Term.literal('x', 'en'));
    expect(HashSet.size(set)).toBe(1);
  });

  it.prop(
    'Equal implies equal hashes, for any constructor arguments',
    {
      args: LiteralArgs,
      other: LiteralArgs,
    },
    ({ args, other }) => {
      const make = ([value, datatype, language, direction]: typeof args) =>
        new Term.Literal(value, Term.namedNode(datatype), language, direction);
      const firstLiteral = make(args);
      const secondLiteral = make(other);
      return (
        !Equal.equals(firstLiteral, secondLiteral) ||
        Hash.hash(firstLiteral) === Hash.hash(secondLiteral)
      );
    },
    { arbitrary: { runs: 500 } },
  );
});

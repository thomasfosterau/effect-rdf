import * as Effect from 'effect/Effect';
import { describe, expect, it } from 'vite-plus/test';
import { N3 } from '@thomasfosterau/effect-rdf/n3';
import { ShExC } from '@thomasfosterau/effect-rdf/shex';
import { Parser, Results } from '@thomasfosterau/effect-rdf/sparql';
import { growth, LINEAR } from './utils/growth.ts';

const options = { baseIri: 'http://example.org/' };

/** Text a parser refuses still has to be read, so the outcome doesn't matter here. */
const read = <E>(parsed: Effect.Effect<unknown, E>) => void Effect.runSync(Effect.exit(parsed));

const repeat = (text: string, length: number) => text.repeat(Math.ceil(length / text.length));

// Coverage on a busy machine is many times slower.
describe('time grows with the input, not its square', { timeout: 30_000 }, () => {
  it.each(['EXTENDS.', 'A.A.:', ':S { @forAll ,/*'])('ShExC: %s', (text) => {
    expect(growth((count) => read(ShExC.parse(repeat(text, count), options)), 10_000)).toBeLessThan(
      LINEAR,
    );
  });
  it.each(['SELECT.', '-A', '.A.A:'])('SPARQL: %s', (text) => {
    expect(growth((count) => read(Parser.parseQuery(repeat(text, count))), 10_000)).toBeLessThan(
      LINEAR,
    );
  });
  it('Notation3 quantifying one name many times', () => {
    const text = '"d" . @forAll :z . :a ha';
    expect(growth((count) => read(N3.parse(repeat(text, count), options)), 10_000)).toBeLessThan(
      LINEAR,
    );
  });
  it('a TSV cell of digits', () => {
    expect(
      growth((count) => read(Results.Tsv.parse(`?a\n${'1'.repeat(count)}`)), 10_000),
    ).toBeLessThan(LINEAR);
  });
});

describe('prefixed names beside words with dots', () => {
  const prologue = 'PREFIX a: <http://a/> PREFIX a.b: <http://ab/> ';
  it.each([
    ['SELECT * { a:x a.b:y ?o.a.b:z a:p 1 }', 'after a statement’s dot'],
    ['SELECT * { ?s ?p -1 .a:x a:p a.b:q.z }', 'after a dot and a letter'],
    ['SELECT(1-?x AS ?y){?s a:x|^a.b:y ?o.}', 'between operators'],
  ])('%s', (query) => {
    expect(Effect.runSync(Effect.result(Parser.parseQuery(prologue + query)))._tag).toBe('Success');
  });
  it('in ShExC', () => {
    const schema = Effect.runSync(ShExC.parse(`${prologue}a:S CLOSED{a.b:p .;a:q a.b:T}`));
    expect(schema).toMatchObject({ shapes: [{ id: 'http://a/S' }] });
  });
});

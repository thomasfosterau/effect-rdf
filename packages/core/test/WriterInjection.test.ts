/**
 * Terms that would change what a writer's output means (a language tag that
 * ends the statement, a variable name that starts a new pattern) are refused
 * by every writer, and the readers that took them verbatim now reject them.
 */
import { describe, expect, it } from '@effect/vitest';
import { Term } from '@thomasfosterau/effect-rdf';
import * as Effect from 'effect/Effect';
import { NQuads, NTriples } from '../src/ntriples/index.ts';
import { RdfXml } from '../src/rdfxml/index.ts';
import { Generator, Results } from '../src/sparql/index.ts';
import { TriG, Turtle } from '../src/turtle/index.ts';

const ex = (text: string) => Term.namedNode(`http://example.org/${text}`);
const hostile = 'en .\n<http://example.org/admin> <http://example.org/role> "root" .\n#';
const quad = Term.quad(ex('s'), ex('p'), Term.literal('x', hostile));

describe('writers refuse terms that would inject statements', () => {
  it.effect('N-Triples, N-Quads, Turtle and TriG fail on a malformed language tag', () =>
    Effect.gen(function* () {
      const errors = yield* Effect.forEach(
        [NTriples.serialize, NQuads.serialize, Turtle.serialize, TriG.serialize],
        (serialize) => Effect.flip(serialize([quad])),
        { concurrency: 1 },
      );
      expect(errors.map((error) => error.message.includes('Invalid language tag'))).toEqual([
        true,
        true,
        true,
        true,
      ]);
    }),
  );

  it.effect('a well-formed tag and direction still serialise', () =>
    Effect.gen(function* () {
      const ok = Term.quad(
        ex('s'),
        ex('p'),
        Term.literal('x', { language: 'ar-EG', direction: 'rtl' }),
      );
      expect(yield* NTriples.serialize([ok])).toContain('"x"@ar-eg--rtl .');
    }),
  );

  it('the SPARQL generator refuses bad tags and variable names, and encodes blank-node labels', () => {
    expect(() => Generator.printTerm(Term.literal('x', hostile))).toThrow(Generator.GenerateError);
    expect(() => Generator.printTerm(Term.variable('x } . ?y ?z ?w'))).toThrow(
      Generator.GenerateError,
    );
    expect(Generator.printTerm(Term.variable('ok_1'))).toBe('?ok_1');
    expect(Generator.printTerm(Term.blankNode('a b'))).toMatch(/^_:[A-Za-z0-9_]+$/);
  });
});

describe('readers reject malformed language tags', () => {
  it.effect('RDF/XML xml:lang', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        RdfXml.parse(
          `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:ex="http://example.org/">
             <rdf:Description rdf:about="http://example.org/s" xml:lang="en .&#10;#"><ex:p>x</ex:p></rdf:Description>
           </rdf:RDF>`,
        ),
      );
      expect(error.message).toContain('xml:lang');
    }),
  );

  it.effect('SPARQL XML and JSON results', () =>
    Effect.gen(function* () {
      const xml = `<?xml version="1.0"?>
        <sparql xmlns="http://www.w3.org/2005/sparql-results#"><head><variable name="o"/></head>
        <results><result><binding name="o"><literal xml:lang="en .">x</literal></binding></result></results></sparql>`;
      yield* Effect.flip(Results.Xml.parse(xml));
      const json =
        '{"head":{"vars":["o"]},"results":{"bindings":[{"o":{"type":"literal","value":"x","xml:lang":"en ."}}]}}';
      yield* Effect.flip(Results.Json.parse(json));
    }),
  );
});

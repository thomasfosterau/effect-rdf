import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Html from '@thomasfosterau/effect-xml/Html';
import { Dataset, Isomorphism, PrefixMap, Term } from '@thomasfosterau/effect-rdf';
import { Rdfa } from '@thomasfosterau/effect-rdf/rdfa';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';

const BASE = 'https://example.org/page';
const prefixes = PrefixMap.make({ s: 'https://schema.org/', ex: 'https://example.org/' });

const roundTrip = (turtle: string) =>
  Effect.gen(function* () {
    const { dataset } = yield* Turtle.parse(turtle);
    const html = yield* Rdfa.serialize(dataset, { prefixes });
    const back = yield* Rdfa.parse(html, { baseIri: BASE });

    return { html, isomorphic: Isomorphism.isomorphic(dataset, back.dataset) };
  });

describe('Rdfa.serialize', () => {
  it.effect('round-trips types, literals, resources and blank nodes', () =>
    Effect.gen(function* () {
      const { isomorphic } = yield* roundTrip(`
        @prefix s: <https://schema.org/> .
        @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
        <https://example.org/ada> a s:Person, <https://other.example/Mathematician> ;
          s:name "Ada", "Ada"@en-GB ;
          s:birthDate "1815-12-10"^^xsd:date ;
          s:knows <https://example.org/charles>, _:friend ;
          <https://other.example/score> 3 .
        _:friend s:name "Mary" ; s:spouse [ s:name "Will" ] .
        _:list s:item ( "a" "b" ) .
      `);
      expect(isomorphic).toBe(true);
    }),
  );

  it.effect('writes rdf:HTML values as markup', () =>
    Effect.gen(function* () {
      const { isomorphic, html } = yield* roundTrip(`
        <https://example.org/x> <https://schema.org/text>
          "<b>bold</b> text"^^<http://www.w3.org/1999/02/22-rdf-syntax-ns#HTML> .
      `);
      expect({ isomorphic, html }).toMatchObject({ isomorphic: true });
      expect(html).toContain('<b>bold</b> text');
    }),
  );

  it.effect('declares only the prefixes it uses', () =>
    Effect.gen(function* () {
      const html = yield* Rdfa.serialize(
        [
          new Term.Quad(
            Term.namedNode('https://other.example/a'),
            Term.namedNode('https://schema.org/name'),
            Term.literal('A'),
            Term.defaultGraph,
          ),
        ],
        { prefixes },
      );
      expect(html).toBe(
        '<div prefix="s: https://schema.org/"><div about="https://other.example/a"><span property="s:name" content="A"></span></div></div>',
      );
    }),
  );

  it.effect.each([
    [
      'a named graph',
      new Term.Quad(
        Term.namedNode('https://example.org/a'),
        Term.namedNode('https://schema.org/name'),
        Term.literal('A'),
        Term.namedNode('https://example.org/g'),
      ),
    ],
    [
      'an IRI RDFa would read as a CURIE',
      new Term.Quad(
        Term.namedNode('https://example.org/a'),
        Term.namedNode('foaf:name'),
        Term.literal('A'),
        Term.defaultGraph,
      ),
    ],
    [
      'a literal with a base direction',
      new Term.Quad(
        Term.namedNode('https://example.org/a'),
        Term.namedNode('https://schema.org/name'),
        Term.literal('A', { language: 'ar', direction: 'rtl' }),
        Term.defaultGraph,
      ),
    ],
  ] as const)('fails for %s', ([, quad]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(Rdfa.serialize([quad]));
      expect(error._tag).toBe('RdfSerializeError');
    }),
  );
});

describe('Rdfa.describe', () => {
  it.effect('annotates one subject, declaring its prefixes', () =>
    Effect.gen(function* () {
      const ada = Term.namedNode('https://example.org/ada');
      const element = yield* Rdfa.describe(
        Dataset.fromIterable([
          new Term.Quad(
            ada,
            Term.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'),
            Term.namedNode('https://schema.org/Person'),
            Term.defaultGraph,
          ),
          new Term.Quad(
            Term.namedNode('https://example.org/other'),
            Term.namedNode('https://schema.org/name'),
            Term.literal('Other'),
            Term.defaultGraph,
          ),
        ]),
        ada,
        { prefixes, element: 'article' },
      );
      expect(Html.serializeFragment([element])).toBe(
        '<article about="[ex:ada]" typeof="s:Person" prefix="ex: https://example.org/ s: https://schema.org/"></article>',
      );
    }),
  );
});

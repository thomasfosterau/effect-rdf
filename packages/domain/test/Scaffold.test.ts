/**
 * `Scaffold.scaffold`: the code written for a fixture ontology is checked in
 * as `fixtures/library.ts`, which the type gate compiles and this suite loads.
 * Regenerate it with `node bin/effect-domain-scaffold.mjs test/fixtures/library.ttl
 * --out test/fixtures/library.ts`.
 */
import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import { readFileSync } from 'node:fs';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';
import * as Scaffold from '../src/Scaffold.ts';
import * as Library from './fixtures/library.ts';

const fixture = new URL('fixtures/library.ttl', import.meta.url);
const parse = Effect.map(Turtle.parse(readFileSync(fixture, 'utf8')), ({ dataset }) => dataset);
const lib = (local: string) => `https://example.org/library#${local}`;

describe('Scaffold', () => {
  it.effect('writes the checked-in module for the fixture ontology', () =>
    Effect.gen(function* () {
      const code = yield* Scaffold.scaffold(yield* parse, { source: 'library.ttl' });
      expect(code).toBe(readFileSync(new URL('fixtures/library.ts', import.meta.url), 'utf8'));
    }),
  );

  it('declares a loadable ontology with supertypes, relationships and correspondences', () => {
    expect(Library.ontology.types.map((type) => type.name)).toEqual([
      'Agent',
      'Work',
      'Book',
      'Person',
    ]);
    expect(Library.Book.ancestors).toEqual(['Book', 'Work']);
    expect(Library.ontology.relationships(Library.Book).map((r) => [r.name, r.range.name])).toEqual(
      [
        ['creator', 'Agent'],
        ['publisher', 'Agent'],
      ],
    );
    expect(Library.Person.correspondences).toEqual([
      { strength: 'equivalent', iri: lib('Person') },
      { strength: 'narrower', iri: 'https://schema.org/Thing' },
      { strength: 'close', iri: 'http://www.wikidata.org/entity/Q5' },
    ]);
  });

  it.effect('scaffolds only the chosen classes, supertypes first', () =>
    Effect.gen(function* () {
      const code = yield* Scaffold.scaffold(yield* parse, {
        classes: [lib('Book'), lib('Work')],
        from: '#domain',
      });
      expect(code).toContain('import { Correspondence, Ontology, Type } from "#domain";');
      expect(code.indexOf('export const Work')).toBeLessThan(code.indexOf('export const Book'));
      // Agent was not chosen: `creator` falls back to a string.
      expect(code).toContain(
        `Schema.Array(Schema.String).pipe(Correspondence.annotate(Correspondence.equivalent("${lib('creator')}")))`,
      );
      expect(code).toContain('export const ontology = Ontology.make([Work, Book]);');
    }),
  );

  it.effect('fails for a class the ontology does not mention', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Scaffold.scaffold(yield* parse, { classes: [lib('Nothing')] }),
      );
      expect(error.message).toContain(lib('Nothing'));
    }),
  );

  it.effect('fails for a subclass cycle', () =>
    Effect.gen(function* () {
      const { dataset } = yield* Turtle.parse(`
        @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
        <urn:x:A> rdfs:subClassOf <urn:x:B> . <urn:x:B> rdfs:subClassOf <urn:x:A> .`);
      const error = yield* Effect.flip(
        Scaffold.scaffold(dataset, { classes: ['urn:x:A', 'urn:x:B'] }),
      );
      expect(error.message).toContain('subclasses of each other');
    }),
  );
});

import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Array from 'effect/Array';
import { PrefixMap, Term } from '@thomasfosterau/effect-rdf';
import { Rdfa } from '@thomasfosterau/effect-rdf/rdfa';

const BASE = 'https://example.org/page';
const objects = (html: string) =>
  Effect.map(Rdfa.parse(html, { baseIri: BASE }), ({ dataset }) =>
    Array.map(Array.fromIterable(dataset), (quad) => quad.object),
  );

describe('Rdfa', () => {
  it.effect('types a datetime by its lexical form', () =>
    Effect.gen(function* () {
      const found = yield* objects(
        `<p prefix="ex: http://example.org/">
           <time property="ex:a" datetime="2026-12-21">today</time>
           <time property="ex:b">P1D</time>
           <time property="ex:c" datetime="soon"></time>
         </p>`,
      );
      expect(
        found.filter(Term.isLiteral).map((literal) => [literal.value, literal.datatype.value]),
      ).toEqual([
        ['2026-12-21', 'http://www.w3.org/2001/XMLSchema#date'],
        ['P1D', 'http://www.w3.org/2001/XMLSchema#duration'],
        ['soon', 'http://www.w3.org/2001/XMLSchema#string'],
      ]);
    }),
  );

  it.effect('returns the prefixes the document declares', () =>
    Effect.gen(function* () {
      const { prefixes } = yield* Rdfa.parse(
        '<p prefix="ex: http://example.org/ bad http://x/"></p>',
      );
      expect(PrefixMap.entries(prefixes)).toEqual([['ex', 'http://example.org/']]);
    }),
  );

  it.effect('fails on nesting deeper than the limit, rather than exhausting the stack', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(Rdfa.parse('<span>'.repeat(1100)));
      expect(error._tag).toBe('RdfParseError');
    }),
  );
});

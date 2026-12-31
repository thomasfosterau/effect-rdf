import { it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import { describe, expect } from 'vite-plus/test';
import { Microdata } from '@thomasfosterau/effect-rdf/structured';

describe('Microdata.toJson', () => {
  // The HTML standard's own example ("Converting HTML to other formats: JSON").
  it.effect('converts nested items, URLs and types', () =>
    Effect.gen(function* () {
      const json = yield* Microdata.toJson(
        `<section itemscope itemtype="http://n.whatwg.org/work" itemid="urn:x:1">
          <h1 itemprop="title">Hedral</h1>
          <img itemprop="work" src="hedral.jpeg">
          <p itemprop="author" itemscope><span itemprop="name">Wolf</span></p>
          <meta itemprop="license" content="CC">
          <time itemprop="date" datetime="2026-12-21">today</time>
        </section>`,
        { baseIri: 'https://example.org/pics/' },
      );
      expect(json).toEqual({
        items: [
          {
            type: ['http://n.whatwg.org/work'],
            id: 'urn:x:1',
            properties: {
              title: ['Hedral'],
              work: ['https://example.org/pics/hedral.jpeg'],
              author: [{ properties: { name: ['Wolf'] } }],
              license: ['CC'],
              date: ['2026-12-21'],
            },
          },
        ],
      });
    }),
  );

  it.effect('follows itemref, keeps tree order and gathers repeated names', () =>
    Effect.gen(function* () {
      const json = yield* Microdata.toJson(
        `<div itemscope itemref="x"><span itemprop="a b">1</span></div>
         <p id="x"><span itemprop="a">2</span></p>`,
      );
      expect(json.items).toEqual([{ properties: { a: ['1', '2'], b: ['1'] } }]);
    }),
  );

  it.effect('writes an item that is a property of itself as ERROR', () =>
    Effect.gen(function* () {
      const json = yield* Microdata.toJson(
        `<div itemscope><div id="loop" itemprop="self" itemscope itemref="loop2"></div></div>
         <div id="loop2"><div itemprop="again" itemscope itemref="loop"></div></div>`,
      );
      expect(json.items).toEqual([
        {
          properties: { self: [{ properties: { again: [{ properties: { self: ['ERROR'] } }] } }] },
        },
      ]);
    }),
  );

  it.effect('drops itemid on an item without a type', () =>
    Effect.gen(function* () {
      const json = yield* Microdata.toJson('<p itemscope itemid="urn:x"></p>');
      expect(json.items).toEqual([{ properties: {} }]);
    }),
  );

  it.effect('replaces a lone surrogate in a property name', () =>
    Effect.gen(function* () {
      const { dataset } = yield* Microdata.parse('<p itemscope><a itemprop="\ud800">x</a></p>', {
        baseIri: 'https://example.org/',
      });
      expect([...dataset].map((quad) => quad.predicate.value)).toContain(
        'https://example.org/#%EF%BF%BD',
      );
    }),
  );
});

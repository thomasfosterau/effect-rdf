import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Order from 'effect/Order';
import { describe, expect, it } from '@effect/vitest';
import * as Dataset from '@thomasfosterau/effect-rdf/Dataset';
import * as Term from '@thomasfosterau/effect-rdf/Term';
import * as DocumentLoader from '@thomasfosterau/effect-rdf/jsonld/DocumentLoader';
import { Structured } from '@thomasfosterau/effect-rdf/structured';

const SCHEMA = 'http://schema.org/';
const name = Term.namedNode(`${SCHEMA}name`);

const page = (head: string, body = '') =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

const script = (json: string, type = 'application/ld+json') =>
  `<script type="${type}">${json}</script>`;

const named = (dataset: Dataset.Dataset) =>
  globalThis.Array.from(dataset).filter((quad) => quad.predicate.equals(name));

const label = (term: Term.Term) =>
  Term.isNamedNode(term) || Term.isBlankNode(term) || Term.isLiteral(term) ? term.value : '';

const objectsOf = (dataset: Dataset.Dataset) =>
  Array.sort(
    named(dataset).map((quad) => label(quad.object)),
    Order.String,
  );

const subjectsOf = (dataset: Dataset.Dataset) =>
  Array.sort(Array.dedupe(named(dataset).map((quad) => label(quad.subject))), Order.String);

describe('Structured.extractAll', () => {
  it.effect('merges RDFa and JSON-LD, resolving JSON-LD against the page base', () =>
    Effect.gen(function* () {
      const { dataset } = yield* Structured.extractAll(
        page(
          `<base href="/articles/">${script(`{"@id": "one", "${SCHEMA}name": "From JSON-LD"}`)}`,
          `<p vocab="${SCHEMA}" about="two"><span property="name">From RDFa</span></p>`,
        ),
        { baseIri: 'https://example.org/index.html' },
      );
      expect(objectsOf(dataset)).toEqual(['From JSON-LD', 'From RDFa']);
      expect(subjectsOf(dataset)).toEqual([
        'https://example.org/articles/one',
        'https://example.org/articles/two',
      ]);
    }),
  );

  it.effect('reads every block, with media type parameters, as one document', () =>
    Effect.gen(function* () {
      const { dataset } = yield* Structured.extractAll(
        page(
          script(`{"@id": "_:a", "${SCHEMA}name": "A"}`, 'Application/LD+JSON; charset=utf-8') +
            script(`[{"@id": "_:a", "${SCHEMA}name": "B"}]`) +
            script(`{"ignored": true}`, 'application/json'),
        ),
      );
      expect(objectsOf(dataset)).toEqual(['A', 'B']);
      // `_:a` names one node across the blocks.
      expect(subjectsOf(dataset).length).toBe(1);
    }),
  );

  it.effect('reads microdata too, keeping the blank nodes of each syntax apart', () =>
    Effect.gen(function* () {
      const { dataset } = yield* Structured.extractAll(
        page(
          script(`{"${SCHEMA}name": "JSON-LD"}`),
          `<p vocab="${SCHEMA}" typeof="Thing"><span property="name">RDFa</span></p>` +
            `<p itemscope itemtype="${SCHEMA}Thing"><span itemprop="name">Microdata</span></p>`,
        ),
        { blankNodePrefix: 'b' },
      );
      expect(objectsOf(dataset)).toEqual(['JSON-LD', 'Microdata', 'RDFa']);
      expect(subjectsOf(dataset).length).toBe(3);
    }),
  );

  it.effect('fails on an invalid block, or drops it with invalidJsonLd: skip', () =>
    Effect.gen(function* () {
      const html = page(
        script('{ not json') +
          script(`{"@context": "https://schema.org", "name": "Remote"}`) +
          script(`{"${SCHEMA}name": "Kept"}`),
      );
      const failure = yield* Effect.flip(Structured.extractAll(html));
      expect(failure._tag).toBe('RdfParseError');
      expect(failure.message).toContain('invalid JSON');
      // The remote context cannot load, so that block drops too.
      const { dataset } = yield* Structured.extractAll(html, { invalidJsonLd: 'skip' });
      expect(objectsOf(dataset)).toEqual(['Kept']);
    }),
  );

  it.effect('loads remote contexts through the given loader', () =>
    Effect.gen(function* () {
      const documentLoader = DocumentLoader.makeStatic({
        'https://schema.org': { '@context': { '@vocab': SCHEMA } },
      });
      const { dataset } = yield* Structured.extractAll(
        page(script(`{"@context": "https://schema.org", "name": "Remote"}`)),
        { documentLoader },
      );
      expect(objectsOf(dataset)).toEqual(['Remote']);
    }),
  );

  it.effect('reads an empty page', () =>
    Effect.gen(function* () {
      const { dataset } = yield* Structured.extractAll('');
      expect(dataset.size).toBe(0);
    }),
  );
});

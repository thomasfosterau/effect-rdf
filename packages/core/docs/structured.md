# Structured data (`@thomasfosterau/effect-rdf/structured`)

Web pages publish structured data in two embedded syntaxes: RDFa attributes and JSON-LD
`<script type="application/ld+json">` blocks (how most schema.org data is published). This subpath
parses a page once and reads both into one dataset, as structured-data extractors do.

| Module       | Contents                                                                                  |
| ------------ | ----------------------------------------------------------------------------------------- |
| `Structured` | `extractAll` (HTML text), `extractDocument` and `embeddedJsonLd` (an `Html.HtmlDocument`) |

It builds on [`/rdfa`](rdfa.md) and [`/jsonld`](jsonld.md), so it needs the optional peers
`@thomasfosterau/effect-xml` and `@thomasfosterau/effect-parse`.

## Reading a page

```ts
import * as Effect from 'effect/Effect';
import { Structured } from '@thomasfosterau/effect-rdf/structured';
import * as DocumentLoader from '@thomasfosterau/effect-rdf/jsonld/DocumentLoader';

const page = `<html><head>
  <script type="application/ld+json">
    {"@context": "https://schema.org", "@type": "Article", "headline": "Hello"}
  </script>
</head><body vocab="http://schema.org/">
  <p typeof="Person"><span property="name">Ada</span></p>
</body></html>`;

const { dataset } = Effect.runSync(
  Structured.extractAll(page, {
    baseIri: 'https://example.org/hello',
    documentLoader: DocumentLoader.makeStatic({
      'https://schema.org': { '@context': { '@vocab': 'http://schema.org/' } },
    }),
  }),
);
```

- `baseIri` is the page's address; a `<base href>` in the page is resolved against it, for both
  syntaxes.
- The JSON-LD blocks are read as one document, as JSON-LD 1.1's `extractAllScripts` does: an array
  block contributes its elements, and a blank node label names the same node in every block. RDFa
  and JSON-LD blank nodes stay apart.
- A block's remote `@context` loads through `documentLoader`, else the `DocumentLoader` service if
  provided (`DocumentLoader.layerHttp` fetches over `HttpClient`), else it fails.
- `invalidJsonLd: 'skip'` drops a block that is not JSON or fails to convert, instead of failing
  the read; then each block is converted on its own.
- The returned prefixes are those the RDFa declares.

Not yet: Microdata.

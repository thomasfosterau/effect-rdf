# Structured data (`@thomasfosterau/effect-rdf/structured`)

Web pages publish structured data in three embedded syntaxes: RDFa attributes, microdata
attributes (`itemscope`, `itemprop`) and JSON-LD `<script type="application/ld+json">` blocks (how
most schema.org data is published). This subpath parses a page once and reads all three into one
dataset, as structured-data extractors do.

| Module       | Contents                                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `Structured` | `extractAll` (HTML text), `extractDocument` and `embeddedJsonLd` (an `Html.HtmlDocument`)                                                       |
| `Microdata`  | `parse` (HTML text), `parseDocument` (an `Html.HtmlDocument`), `defaultRegistry`; `toJson` and `toJsonDocument` (the HTML standard's JSON form) |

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

- `baseIri` is the page's address; a `<base href>` in the page is resolved against it, for every
  syntax.
- The JSON-LD blocks are read as one document, as JSON-LD 1.1's `extractAllScripts` does: an array
  block contributes its elements, and a blank node label names the same node in every block. Each
  syntax's blank nodes stay apart from the others'.
- A block's remote `@context` loads through `documentLoader`, else the `DocumentLoader` service if
  provided (`DocumentLoader.layerHttp` fetches over `HttpClient`), else it fails.
- `invalidJsonLd: 'skip'` drops a block that is not JSON or fails to convert, instead of failing
  the read; then each block is converted on its own.
- The returned prefixes are those the RDFa declares.

## Microdata

`Microdata.parse` follows the W3C [Microdata to RDF](https://w3c.github.io/microdata-rdf/) note,
with its `itemprop-reverse` extension:

- Every top-level item (an `itemscope` without `itemprop` or `itemprop-reverse`) is read, with its
  properties found through descendants and `itemref`. An `itemid` names the item; otherwise it is
  a blank node. An item that is, through `itemref`, a property of itself fails the read.
- Each absolute `itemtype` is an `rdf:type`. A property name that is not an absolute IRI expands
  against the item's vocabulary: the `registry` prefix its first type starts with, or else that
  type up to its last `/` or `#`. A nested item without a type keeps its parent's vocabulary, and
  an item with neither expands names against the page (`page#name`).
- Values follow the element: `content` of `<meta>`; a resolved IRI from `href`, `src` or `data`
  (`<a>`, `<link>`, `<img>`, `<object>`, ...); numbers from `<data>` and `<meter>` typed
  `xsd:integer` or `xsd:double`; `<time datetime>` typed by its form (`xsd:date`, `xsd:dateTime`,
  `xsd:duration`, ...); otherwise the text, tagged with the element's language.
- A registry entry's `subPropertyOf` and `equivalentProperty` state those properties as well; the
  default registry makes schema.org's `additionalType` an `rdf:type`.

### The JSON form

`Microdata.toJson` (HTML text) and `Microdata.toJsonDocument` (an `Html.HtmlDocument`) return the
items in the [HTML standard's JSON form](https://html.spec.whatwg.org/multipage/microdata.html#json),
as `{ items: [{ type, id, properties }] }`, with no vocabulary or registry involved:

```ts
const json = Effect.runSync(
  Microdata.toJson(
    '<p itemscope itemtype="https://schema.org/Person"><span itemprop="name">Ada</span></p>',
  ),
);
// { items: [{ type: ['https://schema.org/Person'], properties: { name: ['Ada'] } }] }
```

Every value is a string (`<time>` gives its `datetime`, `<data>` and `<meter>` their `value`, URL
elements their resolved URL) or a nested item. `id` appears only on an item with a type, and an
item that is, through `itemref`, a property of itself appears as `"ERROR"` rather than failing.

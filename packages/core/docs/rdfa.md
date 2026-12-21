# RDFa (`@thomasfosterau/effect-rdf/rdfa`)

[RDFa 1.1](https://www.w3.org/TR/rdfa-core/) reads the statements an HTML page carries in its
`vocab`, `prefix`, `about`, `resource`, `typeof`, `property`, `rel`, `rev`, `content`, `datatype`
and `inlist` attributes. This subpath implements RDFa Core 1.1 with the
[HTML+RDFa 1.1](https://www.w3.org/TR/html-rdfa/) host language rules, which RDFa Lite is a subset
of.

| Module | Contents                                                                          |
| ------ | --------------------------------------------------------------------------------- |
| `Rdfa` | `parse` (HTML text), `parseDocument` (an `Html.HtmlDocument`), `parser`, `format` |

To read a page's embedded JSON-LD with its RDFa, see [`/structured`](structured.md).

It needs the optional peers `@thomasfosterau/effect-xml` (its `./Html` parser) and
`@thomasfosterau/effect-parse` (effect-xml's own peer).

## Reading

```ts
import * as Effect from 'effect/Effect';
import { Rdfa } from '@thomasfosterau/effect-rdf/rdfa';

const html = `
  <article vocab="http://schema.org/" typeof="BlogPosting">
    <h1 property="headline">Hello</h1>
    <time property="datePublished" datetime="2026-12-21">21 December</time>
  </article>`;

const { dataset } = Effect.runSync(Rdfa.parse(html, { baseIri: 'https://example.org/hello' }));
```

`baseIri` is the page's address. A `<base href>` in the document is resolved against it, and the
result is the subject of statements about the page itself (`property` on the root element, or an
empty `about`). The returned prefixes are the ones the document declares, not the initial context.

## What it covers

- The RDFa 1.1 initial context: its prefixes (`schema:`, `foaf:`, `dc:`, …) and terms
  (`license`, `describedby`, `role`).
- `vocab`, `prefix` and `xmlns:` declarations; terms, CURIEs, safe CURIEs and `_:` blank nodes.
- Chaining through `rel` and `rev`, including incomplete triples completed by child elements.
- Lists with `inlist`.
- The HTML rules: `rel` and `rev` beside `property` keep only CURIEs and IRIs; `datetime` and the
  text of a `time` element are typed `xsd:date`, `xsd:dateTime`, `xsd:time`, `xsd:duration`,
  `xsd:gYearMonth` or `xsd:gYear` by their form; `rdf:XMLLiteral` and `rdf:HTML` values are the
  element's serialised children.
- Property copying with `rdfa:copy` and `rdfa:Pattern`, and the `role` attribute.

Not yet: the processor graph (warnings and errors as RDF), vocabulary expansion (which fetches the
vocabulary named by `vocab`), and the XHTML, XML and SVG host languages.

## Limits

The processor walks at most 1,024 nested elements, the same limit effect-xml's HTML parser
applies; a hand-built `HtmlDocument` nested deeper fails with `RdfParseError` rather than
exhausting the stack.

# RDFa (`@thomasfosterau/effect-rdf/rdfa`)

[RDFa 1.1](https://www.w3.org/TR/rdfa-core/) reads the statements an HTML, XHTML, SVG or other XML document carries in its
`vocab`, `prefix`, `about`, `resource`, `typeof`, `property`, `rel`, `rev`, `content`, `datatype`
and `inlist` attributes. This subpath implements RDFa Core 1.1 with the
[HTML+RDFa 1.1](https://www.w3.org/TR/html-rdfa/) host language rules for HTML and XHTML, and the
[XML+RDFa](https://www.w3.org/TR/rdfa-core/#xmlrdfa-conformance) rules for SVG and other XML.
RDFa Lite is a subset of both.

| Module | Contents                                                                                                                                                                                                                    |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Rdfa` | `parse` (HTML text), `parseDocument` (an `Html.HtmlDocument`), `parseXml` (XHTML, SVG or other XML text), `parseXmlDocument` (an `Xml.XmlDocument`), `parser`, `format`; `describe` and `serialize` (writing), `serializer` |

To read a page's embedded JSON-LD with its RDFa, see [`/structured`](structured.md).

It needs the optional peers `@thomasfosterau/effect-xml` (its `./Html` and `./Xml` parsers) and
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

## XML host languages

`parseXml` reads XHTML5 (a root element in the XHTML namespace), SVG and any other XML. XHTML keeps
the HTML rules; in SVG and other XML no HTML rule applies, `xml:base` sets the base, `xml:lang`
alone sets the language, and an `rdf:XMLLiteral` value is the element's children in exclusive XML
canonicalisation.

```ts
const svg = `<svg xmlns="http://www.w3.org/2000/svg" prefix="dc: http://purl.org/dc/terms/">
  <title property="dc:title">A circle</title>
</svg>`;

const { dataset } = Effect.runSync(
  Rdfa.parseXml(svg, { baseIri: 'https://example.org/circle.svg' }),
);
```

A prefix bound to a relative IRI is resolved against `baseIri`, the document's own address, never
against `<base>` or `xml:base`.

## The processor graph

`rdfaGraph` picks the graphs a read returns, as RDFa's `rdfagraph` parameter does: `'output'` (the
document's statements, the default), `'processor'` (the processor graph alone) or `'both'`.

```ts
const { dataset } = Effect.runSync(
  Rdfa.parse('<p property="undefinedTerm">x</p>', {
    baseIri: 'https://example.org/',
    rdfaGraph: 'processor',
  }),
);
// _:p0 a rdfa:Warning, rdfa:UnresolvedTerm ; dcterms:description "Unresolved term: undefinedTerm" .
```

Each message is a blank node typed with its level (`rdfa:Warning` or `rdfa:Error`) and its class:
`rdfa:UnresolvedTerm`, `rdfa:UnresolvedCURIE` or `rdfa:PrefixRedefinition` (a `prefix` or
`xmlns:` declaration that rebinds a prefix in scope, the initial context's included). With the
processor graph, a document that fails to parse returns an `rdfa:DocumentError` instead of failing.
Messages carry no `dcterms:date` or `rdfa:context`, so a read stays deterministic.

Not yet: vocabulary expansion (which fetches the vocabulary named by `vocab`).

## Writing

`Rdfa.describe` is the hook for a document writer: it returns an `Html.HtmlElement` describing one
subject, to place among the writer's own markup. `about` names the subject, `typeof` lists its named
types, and each other statement is a child `<span>` with `property` and either `content` (with
`datatype` or `lang`) or `resource`. `rdf:HTML` and `rdf:XMLLiteral` values become the child's
markup. IRIs are written as CURIEs with the `prefixes` given, and the element declares the ones it
uses in a `prefix` attribute.

```ts
import * as Html from '@thomasfosterau/effect-xml/Html';
import * as PrefixMap from '@thomasfosterau/effect-rdf/PrefixMap';

const element = Effect.runSync(
  Rdfa.describe(dataset, Term.namedNode('https://example.org/ada'), {
    prefixes: PrefixMap.make({ s: 'https://schema.org/' }),
    element: 'article',
  }),
);
Html.serializeFragment([element]);
// <article about="https://example.org/ada" typeof="s:Person" prefix="s: https://schema.org/">…
```

`Rdfa.serialize` (and `Rdfa.serializer`) writes a whole graph as one `<div>` holding an element per
subject; `Rdfa.parse` reads it back as an isomorphic graph. A plain string is written without
`lang`, so placed inside an element with a language it takes that language. Writing fails with
`RdfSerializeError` for named graphs, triple terms, literals with a base direction, and an
absolute IRI whose scheme is a prefix in scope (`foaf:name`), which RDFa would read as a CURIE.

## Limits

The processor walks at most 1,024 nested elements, the same limit effect-xml's HTML parser
applies; a hand-built `HtmlDocument` nested deeper fails with `RdfParseError` rather than
exhausting the stack.

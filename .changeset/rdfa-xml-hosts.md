---
'@thomasfosterau/effect-rdf': minor
---

`/rdfa` reads the XHTML5, SVG and XML host languages: `Rdfa.parseXml` and `Rdfa.parseXmlDocument`, with `xml:base`, `xml:lang` and exclusive-canonical `rdf:XMLLiteral` values. A prefix bound to a relative IRI now resolves against the document's address, and `@inlist` values under an element with a current object collect into that object's lists.

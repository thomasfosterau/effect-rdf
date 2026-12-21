---
'@thomasfosterau/effect-rdf': minor
---

`/rdfa`: the processor graph. `rdfaGraph: 'processor' | 'both'` returns warnings (`rdfa:UnresolvedTerm`, `rdfa:UnresolvedCURIE`, `rdfa:PrefixRedefinition`) as RDF, and a document that fails to parse as an `rdfa:DocumentError` instead of a failure.

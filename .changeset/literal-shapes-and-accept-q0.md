---
'@thomasfosterau/effect-rdf': minor
---

`Term.Literal` now always holds one of RDF 1.2's three literal shapes, and its hash agrees with `Equal`. The constructor normalises other combinations instead of storing them: a language tag sets the datatype to `rdf:langString` (or `rdf:dirLangString` with a direction), a direction without a tag is dropped, and `rdf:langString` / `rdf:dirLangString` without a tag become `xsd:string` (as `Term.literal` already did). Before, `new Term.Literal('x', xsd.integer, 'en')` equalled `Term.literal('x', 'en')` but hashed differently, so `HashSet`, `HashMap` and `Dataset` lookups could miss it. Code that read `datatype` off such a literal now sees the language-string datatype.

Content negotiation follows RFC 9110 §12.5.1: `Serialization.negotiate` (and so `Results.negotiate`, `negotiateSerializer` and `SparqlServer`) gives each available type the quality of the most specific `Accept` range that matches it, so `text/turtle;q=0, */*` no longer returns Turtle, and a server with nothing acceptable answers 406. `Serialization.parseAccept` now keeps `q=0` entries (sorted last) and clamps `q` to `[0, 1]`; callers that treated every returned entry as acceptable should skip those with `q === 0`.

---
'@thomasfosterau/effect-rdf': minor
---

`Rdfs.closure(…, { full: true })` now adds the RDF and RDFS axiomatic triples (with the `rdf:_n` axioms for the `rdf:_n` the graph uses) and rule rdfs1, so it entails what RDF 1.1 Semantics requires, such as `ex:Dog rdf:type rdfs:Class` from `ex:rex rdf:type ex:Dog`. The default mode is unchanged.

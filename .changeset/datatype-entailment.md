---
'@thomasfosterau/effect-rdf': minor
---

Add `Entailment`: `entails` decides whether one graph follows from another and `inconsistencies` lists the contradictions in one, under simple, RDF or RDFS entailment with recognised datatypes.

`Rdfs.closure` with `full` follows RDF 1.2: it adds the axioms for `rdf:reifies` and `rdfs:Proposition` and types triple terms as `rdfs:Proposition`. `Vocab.rdfs` has `Proposition`.

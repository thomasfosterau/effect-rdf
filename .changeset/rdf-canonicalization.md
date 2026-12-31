---
'@thomasfosterau/effect-rdf': minor
---

Add `@thomasfosterau/effect-rdf/canonicalization`: RDF Dataset Canonicalization (RDFC-1.0). `Canonicalization.canonicalize` labels a dataset's blank nodes deterministically and returns its canonical N-Quads document, with SHA-256 or SHA-384 and a configurable work limit against hostile datasets. SPARQL's `SHA256`, `SHA384` and `SHA512` functions are also faster.

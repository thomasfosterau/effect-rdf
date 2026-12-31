---
'@thomasfosterau/effect-rdf': minor
---

**Breaking:** the `@thomasfosterau/effect-parse` peer is now 0.7 to 0.11; 0.5 and 0.6 no longer work. The `@thomasfosterau/effect-xml` peer is now 0.9, the first line that accepts them.

N3, SPARQL and ShExC now report input that nests past the parser's limit as "Nested too deeply" at the place it happened, instead of as a syntax error.

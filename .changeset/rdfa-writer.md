---
'@thomasfosterau/effect-rdf': minor
---

`/rdfa` writes RDFa: `Rdfa.describe` returns an element annotating one subject (`about`, `typeof`, a `property` child per statement) for a document writer to place in its own HTML, and `Rdfa.serialize` / `Rdfa.serializer` write a whole graph as an HTML+RDFa fragment that reads back isomorphically.

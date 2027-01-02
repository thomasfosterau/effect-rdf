---
'@thomasfosterau/effect-rdf': minor
---

`JsonLd.flatten` with a context always keeps the nodes in `@graph`, as the W3C tests and jsonld.js do. Before, a document that flattened to a single node had that node at the top level, and an empty one had no `@graph`: read the node from `@graph[0]` instead.

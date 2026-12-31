---
'@thomasfosterau/effect-rdf': patch
---

Faster SPARQL evaluation and serving, with the same results:

- The optimizer orders the patterns of an `OPTIONAL`, a joined group and an `EXISTS` from the variables already bound when they run, instead of scanning the store once per solution.
- The in-memory store's `estimate` reads index sizes only; it no longer scans a predicate's quads whenever the store also holds named graphs.
- A large join over the in-memory store yields to other fibers, so it no longer holds up other requests or a query timeout.
- `LIMIT`, `ASK` and `EXISTS` compute fewer solutions they don't return; joins, property paths and `GRAPH <iri>` over the in-memory store do less work per solution.
- The server encodes streamed bodies a chunk at a time instead of a row at a time.

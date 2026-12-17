---
'@thomasfosterau/effect-rdf': minor
---

Faster SPARQL joins and JSON results. `QuadStore` has an optional `snapshotMatcher`: a store that holds its quads in memory (the built-in one does) returns a synchronous matcher over one snapshot, and the engine then evaluates a basic graph pattern over a single graph without building a stream per solution. A wrapper that replaces a store's `match` must replace or drop `snapshotMatcher` too. SPARQL JSON results write each row with `JSON.stringify` rather than through a Schema encoder; the output is unchanged.

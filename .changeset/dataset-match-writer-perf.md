---
'@thomasfosterau/effect-rdf': patch
---

Faster pattern matching and serialisation. `Dataset.count` no longer builds the matching quads, `Dataset.match` skips index lookups that match every quad, and the in-memory SPARQL store streams matches instead of copying them. The Turtle writer's list detection is linear in the list's length, and the N-Triples writers validate each IRI term once and reuse its cached key.

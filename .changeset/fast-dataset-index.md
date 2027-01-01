---
'@thomasfosterau/effect-rdf': patch
---

Faster datasets, and everything that reads them, with the same results:

- `Dataset` numbers its terms and indexes its quads in sorted arrays. Building the index of 100,000 quads and the first lookup take about a fourteenth of the time, lookups are 2 to 10 times faster, and the SPARQL queries measured take between a tenth and nine tenths of the time. Adding quads one at a time to a new dataset takes about twice as long; `mutate` and `addAll` don't.
- The Turtle and TriG writers take about half the time, N-Triples and N-Quads about two thirds.
- `Rdfs.closure` derives from new statements only instead of starting over each round, about 7 times faster.
- SHACL validation is about 4 times faster, RDFC-1.0 canonicalization about 2.5, and `JsonLd.fromRdf` and `Isomorphism` by about a third.

---
'@thomasfosterau/effect-rdf': minor
---

Faster, with the same results:

- **Datasets.** `Dataset` numbers its terms and indexes its quads in sorted arrays. Building the index of 100,000 quads and the first lookup take about a fourteenth of the time, and lookups are 2 to 10 times faster. Adding quads one at a time to a new dataset takes about 1.5 times as long; `mutate` and `addAll` don't.
- **Parsing.** N-Triples, N-Quads, Turtle and TriG take a fifth to a third less time, as an IRI that repeats is made once.
- **Writing.** Turtle and TriG take about an eighth of the time, and N-Triples and N-Quads less than half. Numbers and strings that are objects of one property may come in another order than before; the order still doesn't depend on that of the input.
- **SPARQL.** Most queries over a `Dataset` are 3 to 10 times faster, and `COUNT(*)` of one pattern reads the index only.
- **SPARQL over SQL.** The store keeps the database's statistics up to date with `ANALYZE` as it grows, runs `+`, `*` and `?` property paths as one recursive query and the top results by count in SQL, and reads each term once rather than in every row. Most queries are 2 to 5 times faster, and some that took SQLite over 10 seconds now take under 100 ms. Loading into PostgreSQL takes half the time. A `Dialect` can have `analyze`. **Breaking:** the SQL of `Translation.compile` and `SqlStore.compile` now gives term ids only, without the dictionary columns after each.
- `Rdfs.closure` derives from new statements only instead of starting over each round, about 50 times faster.
- SHACL validation is about 4 times faster, RDFC-1.0 canonicalization about 4, `JsonLd.fromRdf` about 2, and `Isomorphism` by about a third.

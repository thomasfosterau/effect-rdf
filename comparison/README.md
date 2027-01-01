# Comparison with other libraries

Times effect-rdf beside other JavaScript RDF libraries, and its SQL store beside [stores in other languages](#stores-on-disk), on the same invented data. It is not part of the workspace or of CI, and its dependencies are installed only here:

```sh
cd comparison
npm install --no-package-lock
npm run compare                          # everything, in about ten minutes
npm run compare -- '^sparql' 'effect|n3' # the cases and libraries that match
```

Each contender runs in a process of its own, for a second or more, and the median after a warm-up is printed. Contenders must agree on the number of results, or the row says so. To time a change against the version before it, point `EFFECT_RDF` at the `packages/core` of another checkout.

## Results

January 2027, Node 22.24, on a shared cloud machine (Xeon, 2.1 GHz) with one case running at a time. Treat differences under about 30% as noise. Documents have 100,000 statements about 10,000 people, or a fifth of that for JSON-LD, RDFa, canonicalization and validation, and a tenth for `isomorphic` and `dataset-add`. Oxigraph is a Rust library compiled to WebAssembly; the other libraries are JavaScript.

| Case                      | effect-rdf | JavaScript libraries                           | Oxigraph |
| ------------------------- | ---------- | ---------------------------------------------- | -------- |
| `parse-ntriples`          | 109 ms     | N3.js 94 ms                                    | 197 ms   |
| `parse-nquads`            | 127 ms     | N3.js 120 ms                                   | 228 ms   |
| `parse-turtle`            | 86 ms      | N3.js 77 ms                                    | 182 ms   |
| `parse-trig`              | 86 ms      | N3.js 76 ms                                    | 178 ms   |
| `parse-rdfxml`            | 228 ms     | rdfxml-streaming-parser 202 ms                 | 209 ms   |
| `parse-rdfa`              | 144 ms     | rdfa-streaming-parser 251 ms                   |          |
| `parse-jsonld`            | 55 ms      | jsonld 47 ms                                   | 65 ms    |
| `jsonld-expand`           | 21 ms      | jsonld 29 ms                                   |          |
| `jsonld-flatten`          | 36 ms      | jsonld 42 ms                                   |          |
| `jsonld-compact`          | 42 ms      | jsonld 58 ms                                   |          |
| `jsonld-from-rdf`         | 9.64 ms    | jsonld 8.11 ms                                 |          |
| `write-ntriples`          | 64 ms      | N3.js 86 ms                                    | 83 ms    |
| `write-turtle`            | 92 ms      | N3.js 78 ms                                    | 87 ms    |
| `write-rdfxml`            | 161 ms     |                                                | 123 ms   |
| `isomorphic`              | 20 ms      | rdf-isomorphic 603 ms                          |          |
| `canonicalize`            | 33 ms      | rdf-canonize 26 ms                             |          |
| `shex`                    | 110 ms     | @shexjs/validator 231 ms                       |          |
| `dataset-load`            | 36 ms      | N3.js 232 ms, @rdfjs/dataset 371 ms            | 3355 ms  |
| `match-subject`           | 0.85 ms    | N3.js 4.76 ms                                  | 35 ms    |
| `match-subject-predicate` | 0.71 ms    | N3.js 1.28 ms                                  | 5.81 ms  |
| `match-predicate-object`  | 4.43 ms    | N3.js 38 ms                                    | 1169 ms  |
| `match-statement`         | 0.87 ms    | N3.js 0.97 ms                                  | 6.91 ms  |
| `match-predicate`         | 6.35 ms    | N3.js 144 ms                                   | 1131 ms  |
| `dataset-add`             | 19 ms      | N3.js 17 ms                                    |          |
| `sparql-parse`            | 19 ms      | @traqula/parser-sparql-1-2 43 ms               |          |
| `shacl`                   | 87 ms      | rdf-validate-shacl 158 ms, shacl-engine 233 ms |          |
| `rdfs-closure`            | 42 ms      | N3.js 193 ms                                   |          |

- `dataset-load` builds and indexes a dataset and looks up one subject. Each `match-*` case is 1,000 lookups, apart from `match-predicate`, which is 20 lookups of 10,000 statements each.
- For `write-turtle`, effect-rdf sorts statements, nests blank nodes and writes lists; N3.js writes statements in the order given.
- `dataset-add` makes a new immutable dataset for every statement. `Dataset.mutate` and `Dataset.addAll` add many at once.
- `rdfs-closure` gives N3.js only the five rules that matter to the data; effect-rdf applies all of RDFS.

### SPARQL

The queries are in [data.mjs](data.mjs), over the 100,000 statements. Comunica reads an N3.js store.

| Query                   | effect-rdf | Comunica | Oxigraph |
| ----------------------- | ---------- | -------- | -------- |
| `sparql-lookup`         | 0.05 ms    | 0.61 ms  | 0.05 ms  |
| `sparql-join`           | 0.63 ms    | 18 ms    | 0.85 ms  |
| `sparql-join-all`       | 24 ms      | 76 ms    | 121 ms   |
| `sparql-optional`       | 17 ms      | 409 ms   | 46 ms    |
| `sparql-filter`         | 3.67 ms    | 33 ms    | 4.22 ms  |
| `sparql-regex`          | 6.44 ms    | 43 ms    | 7.51 ms  |
| `sparql-order-limit`    | 6.77 ms    | 50 ms    | 43 ms    |
| `sparql-order-all`      | 49 ms      | 222 ms   | 92 ms    |
| `sparql-optional-three` | 0.76 ms    | 15 ms    | 0.96 ms  |
| `sparql-group`          | 20 ms      | 143 ms   | 16 ms    |
| `sparql-distinct`       | 2.91 ms    | 16 ms    | 3.43 ms  |
| `sparql-count`          | 0.08 ms    | 18 ms    | 34 ms    |
| `sparql-minus`          | 7.39 ms    | 19 ms    | 18 ms    |
| `sparql-not-exists`     | 22 ms      | 252 ms   | 32 ms    |
| `sparql-exists`         | 49 ms      | 2803 ms  | 424 ms   |
| `sparql-union`          | 4.87 ms    | 51 ms    | 93 ms    |
| `sparql-distinct-all`   | 50 ms      | 317 ms   | 348 ms   |
| `sparql-star`           | 54 ms      | 230 ms   | 387 ms   |
| `sparql-chain`          | 0.12 ms    | 23 ms    | 0.11 ms  |
| `sparql-triangle`       | 60 ms      | 165 ms   | 63 ms    |
| `sparql-subquery`       | 20 ms      | 524 ms   | 19 ms    |
| `sparql-values`         | 0.76 ms    | 20 ms    | 1.12 ms  |
| `sparql-bind`           | 19 ms      | 72 ms    | 20 ms    |
| `sparql-lang`           | 59 ms      | 843 ms   | 68 ms    |
| `sparql-limit`          | 0.08 ms    | 10 ms    | 0.06 ms  |
| `sparql-path`           | 24 ms      | 364 ms   | 30 ms    |

## Stores on disk

[`stores/`](stores/) times the [SQL store](../packages/core/docs/sparql-sql.md) on SQLite and on PostgreSQL beside stores that are not JavaScript, over the same data and queries:

- RDFLib (Python), with its rdflib-sqlalchemy store on SQLite, the other one here that keeps RDF in a SQL database;
- Oxigraph (Rust, on RocksDB, called from Python), Apache Jena TDB2 and RDF4J's native store (Java), which have storage of their own.

```sh
cd comparison/stores
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
mvn dependency:copy-dependencies -DoutputDirectory=jars
DATABASE_URL=postgres://localhost/test node run.mjs # without the variable, no PostgreSQL; 'SQLite' runs the stores that match
```

PostgreSQL 16 is on the same machine, with its default settings. `load` includes parsing the Turtle. All the stores that answer a query return the same number of results.

| Case             | effect-rdf, SQLite | effect-rdf, PostgreSQL | RDFLib, SQLite | Oxigraph | Jena TDB2 | RDF4J native |
| ---------------- | ------------------ | ---------------------- | -------------- | -------- | --------- | ------------ |
| `load`           | 933 ms             | 2473 ms                | 4904 ms        | 680 ms   | 2009 ms   | 1946 ms      |
| `lookup`         | 0.15 ms            | 0.41 ms                | 7.22 ms        | 0.04 ms  | 0.04 ms   | 0.02 ms      |
| `join`           | 0.73 ms            | 1.93 ms                | 1333 ms        | 1.22 ms  | 0.74 ms   | 0.61 ms      |
| `join-all`       | 20 ms              | 24 ms                  | over 30 s      | 119 ms   | 49 ms     | 49 ms        |
| `optional`       | 11 ms              | 14 ms                  | over 30 s      | 60 ms    | 39 ms     | 52 ms        |
| `filter`         | 2.14 ms            | 13 ms                  | 379 ms         | 4.90 ms  | 3.40 ms   | 11 ms        |
| `regex`          | 13 ms              | 17 ms                  | 724 ms         | 16 ms    | 16 ms     | 28 ms        |
| `order-limit`    | 14 ms              | 18 ms                  | 527 ms         | 249 ms   | 6.91 ms   | 27 ms        |
| `group`          | 18 ms              | 21 ms                  | over 30 s      | 30 ms    | 23 ms     | 46 ms        |
| `distinct`       | 0.75 ms            | 3.61 ms                | 151 ms         | 3.33 ms  | 11 ms     | 10 ms        |
| `count`          | 2.30 ms            | 7.25 ms                | 1671 ms        | 25 ms    | 14 ms     | 105 ms       |
| `minus`          | 8.88 ms            | 36 ms                  | 1399 ms        | 20 ms    | 5.29 ms   | 14 ms        |
| `not-exists`     | 9.96 ms            | 36 ms                  | over 30 s      | 38 ms    | 20 ms     | 32 ms        |
| `exists`         | 12 ms              | 2.34 ms                | over 30 s      | 368 ms   | 53 ms     | 1740 ms      |
| `union`          | 15 ms              | 20 ms                  | 580 ms         | 58 ms    | 16 ms     | 52 ms        |
| `order-all`      | 58 ms              | 57 ms                  | over 30 s      | 204 ms   | 89 ms     | 113 ms       |
| `distinct-all`   | 56 ms              | 52 ms                  | 2700 ms        | 115 ms   | 137 ms    | 123 ms       |
| `star`           | 30 ms              | 82 ms                  | over 30 s      | 192 ms   | 126 ms    | 212 ms       |
| `chain`          | 0.59 ms            | 1.32 ms                | 159 ms         | 0.12 ms  | 0.15 ms   | 0.16 ms      |
| `triangle`       | 20 ms              | 17 ms                  | over 30 s      | 87 ms    | 64 ms     | 176 ms       |
| `subquery`       | 2.78 ms            | 7.54 ms                | 1173 ms        | 10 ms    | 39 ms     | 48 ms        |
| `values`         | 0.90 ms            | 1.95 ms                | 1598 ms        | 1.73 ms  | 0.92 ms   | 0.80 ms      |
| `bind`           | 23 ms              | 27 ms                  | 656 ms         | 20 ms    | 12 ms     | 24 ms        |
| `lang`           | 33 ms              | 33 ms                  | 4585 ms        | 120 ms   | 148 ms    | 109 ms       |
| `limit`          | 0.15 ms            | 0.61 ms                | 1144 ms        | 0.04 ms  | 0.06 ms   | 9.12 ms      |
| `optional-three` | 0.99 ms            | 2.02 ms                | 2136 ms        | 1.26 ms  | 0.88 ms   | 0.53 ms      |
| `path`           | 21 ms              | 34 ms                  | failed         | 47 ms    | 46 ms     | 109 ms       |

- Every time includes reading all the results in the store's own language. The terms of repeated queries are in memory: effect-rdf keeps up to 200,000.
- A query that finds a few statements (`lookup`, `limit`, `chain`) takes effect-rdf about a tenth of a millisecond to parse and translate to SQL, and on PostgreSQL a round trip or two more. The other stores answer it in less.
- RDFLib's path query exceeds Python's recursion limit.

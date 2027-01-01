# Comparison with other libraries

Times effect-rdf beside other JavaScript RDF libraries, on the same invented data. It is not part of the workspace or of CI, and its dependencies are installed only here:

```sh
cd comparison
npm install --no-package-lock
npm run compare                          # everything, in about ten minutes
npm run compare -- '^sparql' 'effect|n3' # the cases and libraries that match
```

Each contender runs in a process of its own, for a second or more, and the median after a warm-up is printed. Contenders must agree on the number of results, or the row says so. To time a change against the version before it, point `EFFECT_RDF` at the `packages/core` of another checkout.

## Results

January 2027, Node 22.24, on a shared cloud machine (Xeon, 2.1 GHz) with three cases running at once. Treat differences under about 30% as noise. Documents have 100,000 statements about 10,000 people, or a fifth of that for JSON-LD, RDFa, canonicalization and validation, and a tenth for `isomorphic` and `dataset-add`. Oxigraph is a Rust library compiled to WebAssembly; the other libraries are JavaScript.

| Case                      | effect-rdf | JavaScript libraries                           | Oxigraph |
| ------------------------- | ---------- | ---------------------------------------------- | -------- |
| `parse-ntriples`          | 170 ms     | N3.js 147 ms                                   | 225 ms   |
| `parse-nquads`            | 255 ms     | N3.js 200 ms                                   | 279 ms   |
| `parse-turtle`            | 159 ms     | N3.js 103 ms                                   | 222 ms   |
| `parse-trig`              | 144 ms     | N3.js 100 ms                                   | 233 ms   |
| `parse-rdfxml`            | 296 ms     | rdfxml-streaming-parser 224 ms                 | 261 ms   |
| `parse-rdfa`              | 148 ms     | rdfa-streaming-parser 251 ms                   |          |
| `parse-jsonld`            | 66 ms      | jsonld 55 ms                                   | 69 ms    |
| `jsonld-expand`           | 25 ms      | jsonld 35 ms                                   |          |
| `jsonld-flatten`          | 46 ms      | jsonld 44 ms                                   |          |
| `jsonld-compact`          | 43 ms      | jsonld 59 ms                                   |          |
| `jsonld-from-rdf`         | 14 ms      | jsonld 8.70 ms                                 |          |
| `write-ntriples`          | 100 ms     | N3.js 100 ms                                   | 82 ms    |
| `write-turtle`            | 401 ms     | N3.js 85 ms                                    | 91 ms    |
| `write-rdfxml`            | 278 ms     |                                                | 128 ms   |
| `isomorphic`              | 25 ms      | rdf-isomorphic 615 ms                          |          |
| `canonicalize`            | 64 ms      | rdf-canonize 27 ms                             |          |
| `shex`                    | 141 ms     | @shexjs/validator 295 ms                       |          |
| `dataset-load`            | 42 ms      | N3.js 300 ms, @rdfjs/dataset 537 ms            | 5937 ms  |
| `match-subject`           | 0.91 ms    | N3.js 4.71 ms                                  | 34 ms    |
| `match-subject-predicate` | 0.76 ms    | N3.js 1.41 ms                                  | 5.33 ms  |
| `match-predicate-object`  | 4.45 ms    | N3.js 38 ms                                    | 1789 ms  |
| `match-statement`         | 0.98 ms    | N3.js 1.00 ms                                  | 6.71 ms  |
| `match-predicate`         | 6.14 ms    | N3.js 132 ms                                   | 1039 ms  |
| `dataset-add`             | 20 ms      | N3.js 24 ms                                    |          |
| `sparql-parse`            | 22 ms      | @traqula/parser-sparql-1-2 49 ms               |          |
| `shacl`                   | 94 ms      | rdf-validate-shacl 156 ms, shacl-engine 227 ms |          |
| `rdfs-closure`            | 390 ms     | N3.js 244 ms                                   |          |

- `dataset-load` builds and indexes a dataset and looks up one subject. Each `match-*` case is 1,000 lookups, apart from `match-predicate`, which is 20 lookups of 10,000 statements each.
- `write-turtle` is slower than N3.js because the writer sorts statements, nests blank nodes and writes lists; N3.js writes statements in the order given.
- `dataset-add` makes a new immutable dataset for every statement. `Dataset.mutate` and `Dataset.addAll` add many at once.
- `rdfs-closure` gives N3.js only the five rules that matter to the data; effect-rdf applies all of RDFS.

### SPARQL

The queries are in [data.mjs](data.mjs), over the 100,000 statements. Comunica reads an N3.js store.

| Query                   | effect-rdf | Comunica | Oxigraph |
| ----------------------- | ---------- | -------- | -------- |
| `sparql-lookup`         | 0.07 ms    | 0.71 ms  | 0.05 ms  |
| `sparql-join`           | 0.88 ms    | 22 ms    | 0.82 ms  |
| `sparql-join-all`       | 43 ms      | 94 ms    | 164 ms   |
| `sparql-optional`       | 121 ms     | 636 ms   | 59 ms    |
| `sparql-filter`         | 12 ms      | 37 ms    | 5.62 ms  |
| `sparql-regex`          | 45 ms      | 44 ms    | 7.40 ms  |
| `sparql-order-limit`    | 8.75 ms    | 60 ms    | 53 ms    |
| `sparql-order-all`      | 66 ms      | 232 ms   | 95 ms    |
| `sparql-optional-three` | 3.19 ms    | 15 ms    | 1.01 ms  |
| `sparql-group`          | 62 ms      | 205 ms   | 20 ms    |
| `sparql-distinct`       | 13 ms      | 18 ms    | 4.57 ms  |
| `sparql-count`          | 87 ms      | 16 ms    | 36 ms    |
| `sparql-minus`          | 11 ms      | 26 ms    | 19 ms    |
| `sparql-not-exists`     | 102 ms     | 341 ms   | 34 ms    |
| `sparql-exists`         | 156 ms     | 3325 ms  | 434 ms   |
| `sparql-union`          | 7.69 ms    | 57 ms    | 114 ms   |
| `sparql-distinct-all`   | 187 ms     | 392 ms   | 479 ms   |
| `sparql-star`           | 95 ms      | 312 ms   | 249 ms   |
| `sparql-chain`          | 0.17 ms    | 28 ms    | 0.11 ms  |
| `sparql-triangle`       | 87 ms      | 189 ms   | 61 ms    |
| `sparql-subquery`       | 79 ms      | 603 ms   | 17 ms    |
| `sparql-values`         | 0.94 ms    | 20 ms    | 1.08 ms  |
| `sparql-bind`           | 29 ms      | 79 ms    | 20 ms    |
| `sparql-lang`           | 139 ms     | 824 ms   | 67 ms    |
| `sparql-limit`          | 0.09 ms    | 11 ms    | 0.06 ms  |
| `sparql-path`           | 59 ms      | 381 ms   | 31 ms    |

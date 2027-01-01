# Conformance

The data model has no W3C suite of its own; it is exercised by every syntax subpath's suites (N-Triples, Turtle, TriG, RDF/XML, JSON-LD, N3) and by the SPARQL evaluation suite, which compare graphs with `Isomorphism.isomorphic`. Its unit tests cover terms, datasets, IRIs, XSD, RDFS and isomorphism, and RDF/JSON's (`test/rdfjson/`) its schemas, parser, serialiser and round trips; RDF/JSON has no W3C suite.

Every suite below runs when it is checked out under `.test-suites` (`scripts/fetch-test-suites.sh`, or set `RDF_TEST_SUITES`), and skips otherwise. Each subpath's suites live in `test/<subpath>/`; manifests and expected results are read with `/turtle`, `/ntriples` and `/rdfxml`.

**RDF Dataset Canonicalization** (`/canonicalization`): `test/canonicalization/Conformance.test.ts` runs the [W3C RDFC-1.0 test suite](https://github.com/w3c/rdf-canon/tree/main/tests) (`.test-suites/rdf-canon`): all 86 tests pass (64 canonical documents, 21 issued identifier maps and the negative test, which must hit the default work limit).

**CSV on the Web**: the [W3C CSVW test suite](https://github.com/w3c/csvw/tree/gh-pages/tests) (`.test-suites/csvw`). The suite's CSV files are split into records by a test-only stand-in for `effect-csv` (`test/csvw/support/csv.ts`).

| Manifest                   | Result                       |
| -------------------------- | ---------------------------- |
| `manifest-validation.ttl`  | 282 / 282 run (none skipped) |
| `manifest-rdf.ttl` (RDF)   | 270 / 270 run (none skipped) |
| `manifest-json.ttl` (JSON) | 270 / 270 run (none skipped) |

RDF results are compared with `Isomorphism.isomorphic`, JSON results structurally. The harness feeds the `Loader` what HTTP would: the `Link` header a test declares (`csvt:httpLink`: `test014`, `test016`, `test120`, `test122`) and one site-wide `/.well-known/csvm` file for every test (the suite ships none: the two default locations, then `{+url}.json` and `csvm.json`, where `test260` and `test259` keep their metadata).

**SHACL**: the W3C SHACL test suite (`.test-suites/data-shapes`): all 98 SHACL Core tests pass. The 22 SHACL-SPARQL tests (`sparql/`) need a SPARQL evaluator; they run in `@thomasfosterau/effect-rdf/sparql`'s suite, where all 22 pass, and all 98 Core tests pass with the evaluator installed.

**RDF Semantics** (root, `Entailment`): `test/rdfs/conformance.test.ts` runs every W3C RDF 1.1 and RDF 1.2 Semantics test (`rdf-tests/rdf/rdf11/rdf-mt`, `rdf-tests/rdf/rdf12/rdf-semantics`) under its own regime and recognised datatypes, through `Entailment.entails` and, where the expected result is a contradiction, `Entailment.inconsistencies`. 47 of 48 RDF 1.1 tests pass, and all 29 RDF 1.2 tests. Skipped: `rdfs-entailment-test001`, which needs `rdf:XMLLiteral` recognised.

**N-Triples and N-Quads** (`/ntriples`): The full W3C rdf11 / rdf12 N-Triples and N-Quads suites pass (syntax and canonicalisation): `test/ntriples/conformance.test.ts`.

**Turtle and TriG** (`/turtle`): Every W3C rdf11 / rdf12 Turtle and TriG syntax and evaluation test passes, and every positive test round-trips through the serializer: `test/turtle/conformance.test.ts`.

**Notation3** (`/n3`): `test/n3/conformance.test.ts` runs the W3C N3 CG suite (`.test-suites/N3/tests`):
the Turtle, N3 parser and extended N3 parser manifests, positive and
negative syntax and evaluation tests. Every positive test is additionally
round-tripped through the serializer (and, where RDF-compatible, through a
core dataset). See the test file for the documented skip list.

**JSON-LD** (`/jsonld`): The W3C JSON-LD 1.1 expand, compact, flatten, toRdf, fromRdf, remote-doc and framing suites pass (`test/jsonld/`); the only tests skipped are JSON-LD 1.0-only ones and the ones that need generalized RDF. Of the 50 tests of the HTML script extraction manifest, 42 pass; the 8 skipped are listed in the test file: four need an HTML `<base>` element resolved against the `base` option, three need a single flattened node kept in `@graph`, and `tr006` contradicts `te006`.

**RDF/XML** (`/rdfxml`): Every test of the W3C RDF 1.1 and RDF 1.2 RDF/XML suites passes (`test/rdfxml/Conformance.test.ts`), including `rdf:version`, base direction via `its:dir`, triple terms and annotations.

**RDFa** (`/rdfa`): `test/rdfa/Conformance.test.ts` runs the [RDFa test suite](https://github.com/rdfa/rdfa.github.io)'s RDFa 1.1, RDFa Lite 1.1 and processor graph tests in the HTML5, XHTML5, XML and SVG host languages, each an ASK query over the parsed document (the processor graph tests over `rdfaGraph: 'processor'`): 654 of 674 pass (HTML5 218 of 228, XHTML5 233 of 237, XML 158 of 161, SVG 45 of 48). The 20 skipped are listed in the test file: in HTML5, seven need the attributes of a `<head>` start tag, which effect-xml's HTML parser drops; in every host, the tests that need vocabulary expansion, which is not implemented; and XHTML5 0198, which compares an XMLLiteral against one non-canonical serialisation.

**Microdata** (`/structured`): `test/structured/Conformance.test.ts` runs the [Microdata to RDF test suite](https://github.com/w3c/microdata-rdf), comparing each page's graph with its Turtle result, with the suite's registry: all 84 evaluation tests and the one negative test pass.

**XMP** (`/xmp`): There is no public XMP conformance suite; the unit tests are modelled on the ISO 16684-1
examples. `scripts/fetch-test-suites.sh` checks out the metadata sections of
[veraPDF's PDF/A and PDF/UA corpus](https://github.com/veraPDF/veraPDF-corpus), and
`test/xmp/Conformance.test.ts` reads the packet of every file in them: all 497 files that should
pass validation parse (and give the PDF/A part their section tests), and none of the 568 that
should fail makes the reader throw. The ISO 16684-1 examples are not freely published, and the
Adobe XMP Toolkit SDK ships no sample XMP files, only the C++ samples that generate them.

**SPARQL** (`/sparql`): The W3C test suites are run from `.test-suites/rdf-tests/sparql` (or
`$RDF_TEST_SUITES`), using `/turtle`, `/ntriples` and `/rdfxml` to read
manifests and data:

- **Syntax**: 574 / 574 (SPARQL 1.0, 1.1 query and update, 1.2) — every
  positive test also round-trips through `Generator.print`.
- **Evaluation**: 775 / 775 runnable query, update and CSV/TSV result tests
  (SPARQL 1.0, 1.1, 1.2). Result sets are compared up to blank node renaming
  (numeric literals by value); ordered results check the `ORDER BY` keys.
  The 40 `sparql11/entailment` tests that hold under RDF, RDFS or D entailment
  query the data's `Rdfs.closure`. The 47 that hold under OWL 2 Direct Semantics,
  26 of them under nothing weaker, query it through `/sparql/owl`'s `OwlStore`.
  The 4 that hold under RIF entailment query it through `/sparql/rif`'s
  `RifStore`: three name documents of the RIF test suite below, and `rif01`'s
  comes from a copy in [Sesame](https://github.com/ansell/openrdf-sesame). `rif04`
  imports an OWL ontology, which is read under RDFS (`owlProfiles: 'rdfs'`).
  Skipped (7): `sparql11/service` (federation needs remote endpoints, so these
  run over HTTP below).
- **Evaluation over HTTP** (`test/sparql/HttpEvalConformance.test.ts`): 705 / 705
  runnable tests pass with each test's data loaded into an
  in-process server and every query sent by the client, with results parsed
  from JSON, XML and TSV. Skipped: `sparql11/entailment` and
  `sparql11/service` (below).
- **Regular expressions** (`test/sparql/RegexConformance.test.ts`): 2,803
  `fn:matches` and `fn:replace` tests of the [QT4 XPath/XQuery suite](https://github.com/qt4cg/qt4tests)
  that apply to XPath 3.1, run against `REGEX` and `REPLACE`, which are defined
  as those functions. No valid pattern gives a wrong answer. Not run: 14 tests
  listed in the test file with their reasons (one repeats an atom more often
  than the program size cap allows, the rest use other XPath or XQuery features
  or XML Schema 1.0 rules) and those only for XPath 4.0. The engine also accepts
  129 patterns that XPath 3.1 rejects, with their JavaScript meaning: character
  escapes such as `\x41`, word boundaries, lookahead, named groups, and
  unescaped brackets and braces. So a POSIX class such as `[[:alpha:]]` is not
  an error, but does not mean what it does elsewhere.
- **Federation** (`sparql11/service`): 7 / 7, with one in-process server per
  endpoint (the servers are federated themselves, for nested `SERVICE`).

The protocol suites in `.test-suites/rdf-tests/sparql/sparql11` are run
in-process against the server, reading the HTTP requests and expected
responses from the manifests — once against `SparqlServer.handler` and once
against the `SparqlApi` routes (`SparqlApiBuilder`), with the same results.
They live in `@thomasfosterau/effect-sparql-node`'s tests
(`test/ProtocolConformance.test.ts`), since `SparqlApi` is that package's:

- **SPARQL 1.1 Protocol** (`protocol`): 34 / 34 on both.
- **Graph Store Protocol** (`graph-store-protocol`, direct and indirect
  identification, graph creation by `POST`, `multipart/form-data`): 14 / 14
  on both (13 listed tests plus `head_non_existing_direct`, which the
  manifest defines but does not list).
- **Service Description** (`service-description`): 3 / 3 on both (the
  manifest has no machine-readable requests; the three checks are
  implemented directly).
- **Skipped**: `http-rdf-update` — deprecated (`dawg:Deprecated`, superseded
  by `graph-store-protocol`), its requests are prose-only and depend on state
  it never creates.

**OWL** (`/owl`): the W3C OWL 2 test cases are not run. Besides the SPARQL entailment tests above,
`test/owl/Differential.test.ts` compares the reasoner with a brute-force search of small models on
random ontologies, and each list it gives (instances, superclasses, values, …) with asking about
every candidate in turn.

**RIF** (`/rif`): `test/rif/conformance.test.ts` runs the 46 RIF Core cases of the
[W3C RIF test suite](https://www.w3.org/2005/rules/wiki/Test) from the copy in
[fockes_reasoner](https://github.com/WhiteGobo/fockes_reasoner) (`.test-suites/rif-tests`); w3.org has it
only as an archive. 41 pass: every entailment, syntax and import test but the 5 that are about graphs
interpreted as OWL, which are skipped. `Modeling_Brain_Anatomy` imports an OWL ontology too, and
passes with it read under RDFS. Three mistakes in the suite's files are corrected as they are read,
each listed in `test/rif/support/suite.ts`: a datatype that doesn't exist, and two calls of
`func:substring` that count from 0. Under the RDFS profile, what follows from a graph alone is
compared with `Rdfs.closure`.

**SHACL-SPARQL** (`/sparql/shacl`): the W3C SHACL test suite (`.test-suites/data-shapes`, or
`$RDF_TEST_SUITES`): all **22 / 22** SHACL-SPARQL tests (`sparql/`: node,
property, component and pre-binding tests) pass, and all 98 Core tests pass
with the evaluator installed.

**Knowledge-graph tools** (`/sparql/ai`): there is no conformance suite for tools; the tests
(`test/sparql/ai/`) drive every handler against an in-memory engine and round-trip the tools through `McpTest` (`test/sparql/ai/McpClient.test.ts`, which needs effect 4.1; everything else in the package's suite also runs on the 4.0 floor).

**SPARQL over SQL** (`/sparql/sql`):

- The W3C SPARQL 1.0/1.1/1.2 evaluation tests run against SQLite (a fresh
  database per test) **and against PostgreSQL** (PGlite, PostgreSQL compiled
  to WASM, through a small `SqlClient` adapter in `test/sparql/sql/support/pglite.ts`):
  705/705 runnable query, update and result-format tests pass on both (the 70
  entailment and 7 federation tests are skipped). More than half of the queries run entirely as one SQL statement.
- Differential tests compare the SQL store with the in-memory store on
  random queries over random datasets (including data that forces the
  exactness fallbacks).
- Translation tests assert that representative queries are executed entirely
  in SQL and inspect the generated SQL (SQLite and PostgreSQL).
- A bulk-load test loads 100,000 triples and runs a join/filter/count query.

**ShEx** (`/shex`): The tests run the [shexTest](https://github.com/shexSpec/shexTest) suite when
it is checked out under `.test-suites/shexTest` (or set `RDF_TEST_SUITES`):

| Suite                                               | Result                                |
| --------------------------------------------------- | ------------------------------------- |
| `schemas`: ShExC → ShExJ                            | 484 / 484                             |
| `schemas`: ShExJ → ShExC → ShExJ (printer)          | 484 / 484                             |
| `schemas`: ShExR → ShExJ, and ShExJ → ShExR → ShExJ | 482 / 484 each (2 skipped, see below) |
| `negativeSyntax`                                    | 105 / 105                             |
| `negativeStructure`                                 | 19 / 19                               |
| `validation` (status, plus Test-extension output)   | 1309 / 1309                           |

These two ShExR tests are skipped because the RDF is ambiguous. In both, a
labelled triple expression is used in several places, and RDF cannot record
which use defines it: `1Include1` and `ShExR`. The `TwoNegation_pass`
representation test is not checked structurally, because its schema
deliberately breaks the negation requirement.

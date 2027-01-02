# @thomasfosterau/effect-rdf

## 0.10.0

### Minor Changes

- [#339](https://github.com/thomasfosterau/effect-rdf/pull/339) [`7322bc2`](https://github.com/thomasfosterau/effect-rdf/commit/7322bc2070936955abd4469f147bc29243bc53c5) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `JsonLd.flatten` with a context always keeps the nodes in `@graph`, as the W3C tests and jsonld.js do. Before, a document that flattened to a single node had that node at the top level, and an empty one had no `@graph`: read the node from `@graph[0]` instead.

### Patch Changes

- [#342](https://github.com/thomasfosterau/effect-rdf/pull/342) [`28cb2af`](https://github.com/thomasfosterau/effect-rdf/commit/28cb2afda720c0544f9aaa8e4dd82733035854e3) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `SparqlServer`: with `compress` on, a gzipped error message no longer carries the `Content-Length` of the uncompressed text, which made clients such as `fetch` fail instead of reading the message.

- [#337](https://github.com/thomasfosterau/effect-rdf/pull/337) [`fe65cea`](https://github.com/thomasfosterau/effect-rdf/commit/fe65ceab4e6067cd7ef63b38e7def610535d643b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Large SPARQL results are faster: a `CONSTRUCT` of 10,000 triples takes about half the time, and a `SELECT` of 10,000 rows about a quarter less.

- [#336](https://github.com/thomasfosterau/effect-rdf/pull/336) [`f0b0c2a`](https://github.com/thomasfosterau/effect-rdf/commit/f0b0c2a3e3d962aff73715af4732c7d23ab7fb73) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `SUM` and `AVG` add up integers, decimals and doubles about twice as fast, with the same results.

- [#333](https://github.com/thomasfosterau/effect-rdf/pull/333) [`17c73e0`](https://github.com/thomasfosterau/effect-rdf/commit/17c73e02331a7fede9d3f5f829ccdc88b9b335c2) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `JsonLd`: the `<base>` element of an HTML document is resolved against the `base` option instead of being replaced by it. `DocumentLoader.RemoteDocument` has a new optional `htmlBase` that carries the element's `href`.

## 0.9.0

### Minor Changes

- [#325](https://github.com/thomasfosterau/effect-rdf/pull/325) [`996ce3f`](https://github.com/thomasfosterau/effect-rdf/commit/996ce3f86f78e2b1a83d673ddffd3b86d4be2653) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `Entailment`: `entails` decides whether one graph follows from another and `inconsistencies` lists the contradictions in one, under simple, RDF or RDFS entailment with recognised datatypes.
  
  `Rdfs.closure` with `full` follows RDF 1.2: it adds the axioms for `rdf:reifies` and `rdfs:Proposition` and types triple terms as `rdfs:Proposition`. `Vocab.rdfs` has `Proposition`.

- [#329](https://github.com/thomasfosterau/effect-rdf/pull/329) [`4f2811a`](https://github.com/thomasfosterau/effect-rdf/commit/4f2811af047456ffab0f9f388d9e9836ac35eb83) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster, with the same results:
  
  - **Datasets.** `Dataset` numbers its terms and indexes its quads in sorted arrays. Building the index of 100,000 quads and the first lookup take about a fourteenth of the time, and lookups are 2 to 10 times faster. Adding quads one at a time to a new dataset takes about 1.5 times as long; `mutate` and `addAll` don't.
  - **Parsing.** N-Triples, N-Quads, Turtle and TriG take a fifth to a third less time, as an IRI that repeats is made once.
  - **Writing.** Turtle and TriG take about an eighth of the time, and N-Triples and N-Quads less than half. Numbers and strings that are objects of one property may come in another order than before; the order still doesn't depend on that of the input.
  - **SPARQL.** Most queries over a `Dataset` are 3 to 10 times faster, and `COUNT(*)` of one pattern reads the index only.
  - **SPARQL over SQL.** The store keeps the database's statistics up to date with `ANALYZE` as it grows, runs `+`, `*` and `?` property paths as one recursive query and the top results by count in SQL, and reads each term once rather than in every row. Most queries are 2 to 5 times faster, and some that took SQLite over 10 seconds now take under 100 ms. Loading into PostgreSQL takes half the time. A `Dialect` can have `analyze`. **Breaking:** the SQL of `Translation.compile` and `SqlStore.compile` now gives term ids only, without the dictionary columns after each.
  - `Rdfs.closure` derives from new statements only instead of starting over each round, about 50 times faster.
  - SHACL validation is about 4 times faster, RDFC-1.0 canonicalization about 4, `JsonLd.fromRdf` about 2, and `Isomorphism` by about a third.

- [#328](https://github.com/thomasfosterau/effect-rdf/pull/328) [`60a09e8`](https://github.com/thomasfosterau/effect-rdf/commit/60a09e87c8d57c271893286a849ae45a2ccb00ae) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `/owl`, an OWL 2 DL reasoner: `Ontology.fromDataset` reads an ontology from RDF, and `Reasoner` decides consistency, satisfiability and entailment, and finds instances, types, super- and subclasses, property values and equal individuals.
  
  Add `/sparql/owl`: `OwlStore` wraps a `QuadStore` so that SPARQL queries are answered under OWL 2 Direct Semantics entailment. It uses `basicGraphPattern`, a new optional member of `QuadStoreShape` that answers a whole basic graph pattern.
  
  `Vocab.owl` has the rest of the OWL 2 vocabulary.

- [#324](https://github.com/thomasfosterau/effect-rdf/pull/324) [`d2c8a82`](https://github.com/thomasfosterau/effect-rdf/commit/d2c8a8263bdcaa24a69b9d4a58dd01e0ecce044d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `@thomasfosterau/effect-rdf/canonicalization`: RDF Dataset Canonicalization (RDFC-1.0). `Canonicalization.canonicalize` labels a dataset's blank nodes deterministically and returns its canonical N-Quads document, with SHA-256 or SHA-384 and a configurable work limit against hostile datasets. SPARQL's `SHA256`, `SHA384` and `SHA512` functions are also faster.

- [#330](https://github.com/thomasfosterau/effect-rdf/pull/330) [`d192a37`](https://github.com/thomasfosterau/effect-rdf/commit/d192a372b74d3c69ef6477f75d712470d46b04d0) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `/rif`, a rule engine for RIF Core: `RifXml` reads rules in the XML syntax, `Combination` puts them together with what they import and with RDF graphs, and `Reasoner` works out what follows, with every built-in of RIF Datatypes and Built-Ins.
  
  Add `/sparql/rif`: `RifStore` wraps a `QuadStore` so that SPARQL queries are answered under RIF Core entailment.
  
  `xsd:decimal` results with 16 digits or more are no longer written with an exponent, which the datatype doesn't allow: `1/3` is `0.333333333333333333`. `Xsd.canonicalize` had the same mistake.

- [#326](https://github.com/thomasfosterau/effect-rdf/pull/326) [`b4cc173`](https://github.com/thomasfosterau/effect-rdf/commit/b4cc17379a6fe351e3cb17d4307b6baa2fbbe880) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Regular expressions now agree with the XPath/XQuery test suite. This changes what some patterns do in SPARQL `REGEX` / `REPLACE`, SHACL `sh:pattern`, ShEx `pattern` and, where noted, CSVW and N3.
  
  - `\p{Is…}` knows every Unicode 18.0 block, not only fourteen of them.
  - `REPLACE`: `$0` is the whole match, the `q` flag takes the replacement literally, `$N` for a group the pattern does not have is empty, and a stray `$` or `\` in the replacement is an error.
  - The `i` flag no longer applies to escapes such as `\p{Lu}`.
  - The `x` flag removes whitespace wherever it is outside a character class (`a {2}`, `\p{ Lu }`).
  - With the `m` flag, a newline that ends the string no longer starts another, empty line.
  - Groups inside a repeated group are unset at each repetition (also CSVW and N3).
  - Now errors: a repeated quantifier (`a**`, `a{2}{3}`), a quantifier with nothing before it (`{2}a`) and two groups of one name (also CSVW and N3); an empty character class (`[]`) and a back-reference to a group from inside it.

### Patch Changes

- [#323](https://github.com/thomasfosterau/effect-rdf/pull/323) [`45a651b`](https://github.com/thomasfosterau/effect-rdf/commit/45a651b00bf9195dfac251053c07263fcfc7d06f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster SPARQL evaluation and serving, with the same results:
  
  - The optimizer orders the patterns of an `OPTIONAL`, a joined group and an `EXISTS` from the variables already bound when they run, instead of scanning the store once per solution.
  - The in-memory store's `estimate` reads index sizes only; it no longer scans a predicate's quads whenever the store also holds named graphs.
  - A large join over the in-memory store yields to other fibers, so it no longer holds up other requests or a query timeout.
  - `LIMIT`, `ASK` and `EXISTS` compute fewer solutions they don't return; joins, property paths and `GRAPH <iri>` over the in-memory store do less work per solution.
  - The server encodes streamed bodies a chunk at a time instead of a row at a time.

- [#320](https://github.com/thomasfosterau/effect-rdf/pull/320) [`21f053e`](https://github.com/thomasfosterau/effect-rdf/commit/21f053e0f7396d14daf9472668d47cf22801ee10) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `JsonLd` fails with `invalid script element`, not `loading document failed`, when an HTML document's JSON-LD script is not valid JSON.

## 0.8.0

### Minor Changes

- [#313](https://github.com/thomasfosterau/effect-rdf/pull/313) [`e041b87`](https://github.com/thomasfosterau/effect-rdf/commit/e041b87db03277030cdcbb4de03ee45c425f3067) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - **Breaking:** the `@thomasfosterau/effect-parse` peer is now 0.7 to 0.11; 0.5 and 0.6 no longer work. The `@thomasfosterau/effect-xml` peer is now 0.9, the first line that accepts them.
  
  N3, SPARQL and ShExC now report input that nests past the parser's limit as "Nested too deeply" at the place it happened, instead of as a syntax error.

### Patch Changes

- [#315](https://github.com/thomasfosterau/effect-rdf/pull/315) [`8060e1b`](https://github.com/thomasfosterau/effect-rdf/commit/8060e1b633f560142617920bd8bd779e410f07fc) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Bundlers now drop the parts of the library an app doesn't use: `dist/` has one file per module, and the calls each makes while loading are marked pure.

## 0.7.5

### Patch Changes

- [#311](https://github.com/thomasfosterau/effect-rdf/pull/311) [`ed1d9d4`](https://github.com/thomasfosterau/effect-rdf/commit/ed1d9d48cd5e5b16ba9ea83e60b29b54e038f599) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Spell out the one-letter parameter names in the declarations and doc comments, so an editor shows what each argument is. Behaviour is unchanged.

## 0.7.4

No changes in this release.

## 0.7.3

### Patch Changes

- [#305](https://github.com/thomasfosterau/effect-rdf/pull/305) [`dcb290e`](https://github.com/thomasfosterau/effect-rdf/commit/dcb290ee40d2983b026d70d7dc9a93bfe0d30e37) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The SPARQL, ShExC and Notation3 parsers take time proportional to the input on words joined by dots or hyphens (`SELECT.SELECT.…`), unclosed `/*` comments and a name quantified many times. These took quadratic time, so a few tens of kilobytes could block for seconds.

## 0.7.2

### Patch Changes

- [#303](https://github.com/thomasfosterau/effect-rdf/pull/303) [`cc7d1b5`](https://github.com/thomasfosterau/effect-rdf/commit/cc7d1b5cb625a0c6356cf2f7cae7f57afc7686af) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Accept `@thomasfosterau/effect-ext` 0.13 as a peer, so an application that also uses effect-domain 0.2 installs one copy.

## 0.7.1

### Patch Changes

- [#300](https://github.com/thomasfosterau/effect-rdf/pull/300) [`5880f36`](https://github.com/thomasfosterau/effect-rdf/commit/5880f36ee4c23d3565b2b4cf4032a5c097a32f22) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Fix four parser bugs found by fuzzing:
  
  - RDF/XML and XMP documents with many comments or processing instructions before a broken root element take linear time. A few hundred bytes could take minutes.
  - SPARQL reports a prefix named like an `Object.prototype` member (`toString:`, `constructor:`) as undefined unless the query declares it.
  - RDFa leaves a name with such an undeclared prefix (`constructor:a`) as an absolute IRI.
  - Microdata replaces a lone surrogate in a property name with U+FFFD instead of dying.

## 0.7.0

### Minor Changes

- [#295](https://github.com/thomasfosterau/effect-rdf/pull/295) [`2c6daf4`](https://github.com/thomasfosterau/effect-rdf/commit/2c6daf44fcb79c16697c772cbc09902f0ca66290) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Parsers take their blank node label prefixes from `Serialization.BlankNodePrefixes`, a `Context.Reference` whose default is the process-wide counter used before. Provide `Serialization.makeBlankNodePrefixes()` for labels that don't depend on what ran earlier in the process; `Serialization.blankNodePrefix(options)` reads it. An explicit `blankNodePrefix` option still wins. CSVW table groups now load up to four tables at a time.

- [#293](https://github.com/thomasfosterau/effect-rdf/pull/293) [`63427b5`](https://github.com/thomasfosterau/effect-rdf/commit/63427b5db5161eef4329fd46c5394073f8472aa1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `DocumentLoader.makeCached` caches a JSON-LD loader on Effect's `Cache`: concurrent loads of one document share a fetch, failures are not kept, and `timeToLive` (or `layerHttpWith`'s new `cacheTimeToLive`) expires entries. `DocumentLoader.cached` is deprecated in its favour. `SparqlClient` headers accept `Redacted` values, revealed only when the request is sent. XMP's compressed-packet reader caps its output through `Stream`.

- [#298](https://github.com/thomasfosterau/effect-rdf/pull/298) [`1342598`](https://github.com/thomasfosterau/effect-rdf/commit/1342598b3a160007f3a4781d9978094f0ba7a8ea) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - sparql: `Generator.GenerateError` is a `Schema.TaggedError` (`_tag: 'GenerateError'`, built with `new GenerateError({ message })`), with an `isGenerateError` guard. The generator's functions still throw it. `SparqlClient` operations given an AST that holds a term SPARQL cannot write (an invalid variable name, a malformed language tag) now fail with it as a typed error, and send nothing; before, the throw escaped the call or became a defect. `GenerateError` joins the `SparqlClientError` union, and a `SERVICE` pattern that cannot be written fails its evaluation with an `EvaluationError` instead of a defect.
  
  Migration: code that constructs `GenerateError` passes `{ message }`; an exhaustive match over `SparqlClientError` needs a `GenerateError` case.

- [#283](https://github.com/thomasfosterau/effect-rdf/pull/283) [`3d9830f`](https://github.com/thomasfosterau/effect-rdf/commit/3d9830f5d05cc224bfb4b862a1cb906b10581ead) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `/structured`: `Microdata.toJson` and `Microdata.toJsonDocument` return a page's microdata in the HTML standard's JSON form (`{ items: [{ type, id, properties }] }`).

- [#288](https://github.com/thomasfosterau/effect-rdf/pull/288) [`9b57ea5`](https://github.com/thomasfosterau/effect-rdf/commit/9b57ea5e504083824b690f3862fd2897866b04f4) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - JSON-LD models absence with `Option` (breaking):
  
  - `JsonLd.Options.base` is an `Option<string>`: leave it out to use the document URL, pass `Option.none()` for no base IRI (was `null`), or `Option.some(iri)`.
  - `rdfDirection` no longer accepts `null`; leave it out instead.
  - The options objects (`Options`, `ToRdfOptions`, `FromRdfOptions`, `FrameOptions`, `SerializeOptions`) and the loader models (`DocumentLoader.RemoteDocument`, `LoadOptions`, `Response`) no longer accept an explicit `undefined` for an optional member; leave the key out.
  - `JsonLd.parse` reports the `base` option (or `baseIri`) as the result's `baseIri`.

- [#287](https://github.com/thomasfosterau/effect-rdf/pull/287) [`795f69e`](https://github.com/thomasfosterau/effect-rdf/commit/795f69e5fcd573d33f05539a132d6bef0d95361e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Absent values in the data model, N-Triples, Turtle and RDF/JSON modules are now `Option`s instead of `undefined` ([#162](https://github.com/thomasfosterau/effect-rdf/issues/162), part 1). Migrate as follows:
  
  - `Term.Literal.direction` is `Option<Direction>` (was `Direction | undefined`). `Term.literal` and the `Literal` constructor still take a plain direction.
  - `Xsd.Value` `String.direction` is `Option<'ltr' | 'rtl'>`, and `DateTime.timezone` is `Option<number>`.
  - `Serialization.ParseResult.baseIri` (returned by every syntax's `parse`) is `Option<string>`.
  - `Serialization.negotiate(accept, available)` takes `accept` as `Option<string>`.
  - `Serialization.withParseSpan`, `withSerializeSpan` and `withStreamSpan` require a `SpanTarget`.
  - `Namespace.localName` returns `Option<string>`.
  - `Iri.resolve(reference, base?)`: `base` is an optional parameter.
  - `TermCodec.make`'s `decode` returns `Option<A>` (was `A | undefined`).
  - N-Triples `Lexical.decodeEchar`, `Lexical.formatTerm` and `Lexical.parseLanguageTag` return `Option`s; `Lexical.LanguageTag.direction` is an optional key; `Lexical.makeLiteral`'s annotation is an optional parameter; `Grammar.LangDir.direction` is `Option<'ltr' | 'rtl'>`.
  - Options objects no longer accept an explicit `undefined` for an optional member (`Dataset.Pattern`, `Resource`, `Serialization` parse, serialise and byte options, `TermCodec`, `TermJson`, `RdfJson`, the N-Triples `sort` and Turtle serialise options): leave the key out instead.
  - The `TermCodec.localized` / `langString` and `TermJson` literal schemas use optional keys, so an explicit `undefined` no longer decodes.

- [#290](https://github.com/thomasfosterau/effect-rdf/pull/290) [`87856f9`](https://github.com/thomasfosterau/effect-rdf/commit/87856f987b780156b55de98d131ea3fa4b54309a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - SHACL and ShEx model absence with `Option` (breaking):
  
  - `Message.format` and `Message.substitute` take a lookup returning `Option<Term>`.
  - `SemAct.SemActContext.node` is an `Option<Term>`, and a `SemAct.make` handler receives the action's code as an `Option<string>`.
  - `ShExC.ParseResult.baseIri` is an `Option<string>`.
  - The options objects (SHACL `Validator` options and `failOn`, `ValidationReport.makeResult` fields and `ToDatasetOptions`, `Sparql.Violation`, the SHACL-SPARQL `EvaluatorOptions` and `CompileOptions`, `ShExC` parse and print options, `ShapeMap.ParseOptions`, ShEx `Validator.Options`, `SemActContext.triple` / `triples`) no longer accept an explicit `undefined`; leave the key out.

- [#291](https://github.com/thomasfosterau/effect-rdf/pull/291) [`683b113`](https://github.com/thomasfosterau/effect-rdf/commit/683b113c482b14de2b478d869d981e6c866e5701) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - SPARQL and N3 spell absent values as `Option` ([#162](https://github.com/thomasfosterau/effect-rdf/issues/162)):
  
  - `Protocol.parseContentType` returns `Option<ContentType>`; `Protocol.datasetFromParams` succeeds with `Option<DatasetSpec>`, and a decoded `Operation`'s `dataset` / `using` are `Option`s.
  - `ServerFormats.negotiateSerializer` returns `Option<Serializer>`.
  - `Options.Resolved`'s `graphStorePath`, `baseUrl`, `baseIri`, `queryTimeout`, `updateTimeout`, `maxResults` and `cors` are `Option`s.
  - `ServiceDescription.DescriptionOptions.updateEndpoint` is an `Option<string>`.
  - N3 `Model.Document.baseIri` is an `Option<string>`.
  - `QueryBuilder.values` takes rows whose missing keys are `UNDEF`; an explicit `undefined` value is no longer accepted. `QueryBuilder.Row`'s unbound variables are absent keys.
  - Options objects (`EngineOptions`, `RequestOptions`, `Parser.ParseOptions`, `Generator` options, server `Options`, `SparqlClient` options, `SqlStoreOptions`, `ToolOptions`, N3 and SHACL-SPARQL options) no longer accept an explicit `undefined` for an optional member: leave the key out.
  
  The SPARQL AST and algebra, and the evaluator's per-solution types (`Bindings`, `QuadPattern`, expression values), keep `undefined` for unbound slots.

- [#289](https://github.com/thomasfosterau/effect-rdf/pull/289) [`5413ec9`](https://github.com/thomasfosterau/effect-rdf/commit/5413ec95a85fe0ff3fdbe7e355ef16de984b9351) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - RDF/XML's XML tree, XMP and CSVW model absence with `Option` (breaking):
  
  - `Xml.Element.namespace` and `Xml.Attribute.namespace` are `Option<string>` (none: no namespace).
  - `Xml.Document`'s `version`, `encoding`, `standalone` and `doctype`, and `Xml.DocumentType`'s `publicId` and `systemId`, are `Option`s.
  - The options of `RdfXml` (`version`, the serializer's `indent`, `nestBlankNodes`, `typedNodes`, `xmlDeclaration`), `Xmp.SerializeOptions`, `Packet.WrapOptions` / `wrapToSize`, `Extract.PngOptions` and CSVW's `Processor`, `Table`, `Csv2Json` and `Csv2Rdf` options no longer accept an explicit `undefined`; leave the key out.

- [#279](https://github.com/thomasfosterau/effect-rdf/pull/279) [`7bc3204`](https://github.com/thomasfosterau/effect-rdf/commit/7bc3204a0f87380abc910a7f8cc73ded4de96aaa) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add the `@thomasfosterau/effect-rdf/rdfa` subpath: RDFa 1.1 in HTML (RDFa Core with the HTML+RDFa host language rules, RDFa Lite, property copying and the `role` attribute). It needs the optional `@thomasfosterau/effect-xml` peer.

- [#284](https://github.com/thomasfosterau/effect-rdf/pull/284) [`fae75c6`](https://github.com/thomasfosterau/effect-rdf/commit/fae75c69a30cb8ac21c871c09e4d1470ace6473e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `/rdfa`: the processor graph. `rdfaGraph: 'processor' | 'both'` returns warnings (`rdfa:UnresolvedTerm`, `rdfa:UnresolvedCURIE`, `rdfa:PrefixRedefinition`) as RDF, and a document that fails to parse as an `rdfa:DocumentError` instead of a failure.

- [#285](https://github.com/thomasfosterau/effect-rdf/pull/285) [`64d40e3`](https://github.com/thomasfosterau/effect-rdf/commit/64d40e3db39ebfe5db890ae38fea3be92273dbc0) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `/rdfa` writes RDFa: `Rdfa.describe` returns an element annotating one subject (`about`, `typeof`, a `property` child per statement) for a document writer to place in its own HTML, and `Rdfa.serialize` / `Rdfa.serializer` write a whole graph as an HTML+RDFa fragment that reads back isomorphically.

- [#282](https://github.com/thomasfosterau/effect-rdf/pull/282) [`dfb25cd`](https://github.com/thomasfosterau/effect-rdf/commit/dfb25cd54a4d8c068185706ef6945cff7b114423) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `/rdfa` reads the XHTML5, SVG and XML host languages: `Rdfa.parseXml` and `Rdfa.parseXmlDocument`, with `xml:base`, `xml:lang` and exclusive-canonical `rdf:XMLLiteral` values. A prefix bound to a relative IRI now resolves against the document's address, and `@inlist` values under an element with a current object collect into that object's lists.

- [#280](https://github.com/thomasfosterau/effect-rdf/pull/280) [`ec5dfbf`](https://github.com/thomasfosterau/effect-rdf/commit/ec5dfbfaec70f10c11d44aa90cc86d013c564285) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add the `@thomasfosterau/effect-rdf/structured` subpath: `Structured.extractAll` reads a page's RDFa and its embedded JSON-LD blocks into one dataset, from one parse of the HTML.

- [#281](https://github.com/thomasfosterau/effect-rdf/pull/281) [`b76187b`](https://github.com/thomasfosterau/effect-rdf/commit/b76187baeaba711417289f99101039ab0dcf1224) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Read HTML microdata: `Microdata.parse` in `@thomasfosterau/effect-rdf/structured` follows the W3C Microdata to RDF note (with `itemprop-reverse` and vocabulary registries), and `Structured.extractAll` now merges a page's microdata with its RDFa and JSON-LD.

### Patch Changes

- [#275](https://github.com/thomasfosterau/effect-rdf/pull/275) [`63594bd`](https://github.com/thomasfosterau/effect-rdf/commit/63594bdcef6b819ea9dcd5f52e37d55b1e42b3c6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - SPARQL TSV results now escape blank-node labels that are not valid `BLANK_NODE_LABEL`s, so they parse back; `Xsd.canonicalize` keeps every digit of an `xsd:double` instead of rounding it to single precision.

- [#277](https://github.com/thomasfosterau/effect-rdf/pull/277) [`00b7f5d`](https://github.com/thomasfosterau/effect-rdf/commit/00b7f5df7f8df5420f361b4de0cc56d3be4b29e6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Widen the optional `@thomasfosterau/effect-ext` peer to 0.2 through 0.8.

- [#276](https://github.com/thomasfosterau/effect-rdf/pull/276) [`b9e4881`](https://github.com/thomasfosterau/effect-rdf/commit/b9e4881ffdf10122494ec16bd116ea0f0d549c59) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The optional `@thomasfosterau/effect-xml` peer now accepts 0.3 through 0.6 as well as 0.2, so consumers on effect-parse 0.6 can use the RDF/XML, XMP and SPARQL XML paths with current effect-xml.

- [#296](https://github.com/thomasfosterau/effect-rdf/pull/296) [`3e96dc1`](https://github.com/thomasfosterau/effect-rdf/commit/3e96dc154075960fe1750728456fb41b894eda22) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `JsonLd.expand`, `compact`, `flatten`, `frame`, `toRdf` (with `rdf.quads`) and `fromRdf`, and `ShExC.parse` (with `rdf.input.length`), each run in a span named after the function.

## 0.6.0

### Minor Changes

- [#269](https://github.com/thomasfosterau/effect-rdf/pull/269) [`58f1c6b`](https://github.com/thomasfosterau/effect-rdf/commit/58f1c6b2b135e5ef73be9aa7581efd785d62152d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Small fixes from the architecture audit:
  
  - The format registry (`Formats`, `parserFor`, `serializerFor`, `toSchema`, the SPARQL `codecs`) holds `Parser` and `Serializer` rather than `Parser<any>` / `Serializer<any>`. `Parser` and `Serializer` declare their members with method syntax, so a parser with narrower options is still a `Parser`, and options a format doesn't take no longer type-check.
  - XSD lexical checks follow XSD 1.1: `base64Binary` rejects a space after the last character, `token` treats only space, tab, CR and LF as whitespace, and `Name`, `NCName` and `NMTOKEN` use XML's exact name characters, astral ones included.
  - `Iri.relativize` falls back to an absolute-path reference when the same-directory one would not round-trip.
  - N3 values hash once even when their hash is 0, and the ShExC printer escapes IRIs and strings with `Term.escapeIri` and `Term.escapeString`.

- [#266](https://github.com/thomasfosterau/effect-rdf/pull/266) [`2adc70d`](https://github.com/thomasfosterau/effect-rdf/commit/2adc70d23b960acd9fa999c07f953f7883e81ac7) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The `@thomasfosterau/effect-parse` peer range is now `^0.5.0 || ^0.6.0`, the lines the suites pass against. 0.6 was left out before; 0.4 is dropped because the grammars no longer load with it. Upgrade effect-parse to 0.5 or 0.6 if you are on 0.4.

- [#259](https://github.com/thomasfosterau/effect-rdf/pull/259) [`d1aa9ed`](https://github.com/thomasfosterau/effect-rdf/commit/d1aa9edff03769fc71cc64f80abb1cc87ee81304) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `DocumentLoader.layerHttp` now refuses non-HTTP schemes, `localhost` and loopback, private and link-local addresses, times out after 10 seconds, refuses documents over 1 MiB and keeps at most 100 documents in its cache. `layerHttpWith` and `makeHttpWith` take an `HttpOptions` to change those limits, `refusal(url)` explains a refusal, and `cached` takes a `capacity`. HTML script extraction is now linear in the page size.

- [#261](https://github.com/thomasfosterau/effect-rdf/pull/261) [`98d4951`](https://github.com/thomasfosterau/effect-rdf/commit/98d49514f1943d0b051b57bdc6af235b4d7a690e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Rdfs.closure(…, { full: true })` now adds the RDF and RDFS axiomatic triples (with the `rdf:_n` axioms for the `rdf:_n` the graph uses) and rule rdfs1, so it entails what RDF 1.1 Semantics requires, such as `ex:Dog rdf:type rdfs:Class` from `ex:rex rdf:type ex:Dog`. The default mode is unchanged.

- [#264](https://github.com/thomasfosterau/effect-rdf/pull/264) [`71763ac`](https://github.com/thomasfosterau/effect-rdf/commit/71763aca014dc0f73b953069e2a6dce4a2eee3d0) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster SPARQL joins and JSON results. `QuadStore` has an optional `snapshotMatcher`: a store that holds its quads in memory (the built-in one does) returns a synchronous matcher over one snapshot, and the engine then evaluates a basic graph pattern over a single graph without building a stream per solution. A wrapper that replaces a store's `match` must replace or drop `snapshotMatcher` too. SPARQL JSON results write each row with `JSON.stringify` rather than through a Schema encoder; the output is unchanged.

- [#260](https://github.com/thomasfosterau/effect-rdf/pull/260) [`420f9f4`](https://github.com/thomasfosterau/effect-rdf/commit/420f9f4544640d9f254b5ba1168d1f6f647676a6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `ORDER BY` now orders literals consistently: numerics (all numeric datatypes, `NaN` first) by value, other typed literals by datatype and then value, so the order no longer depends on the input order. `xsd:float` values are written in the float canonical form (`0.1` is `1.0E-1`; new `Xsd.canonicalFloat`). `Lexical.blankNodeLabel` now encodes labels starting with `x_` as well, and writes escaped labels as `x_…`, so two distinct blank nodes never get the same label.

- [#265](https://github.com/thomasfosterau/effect-rdf/pull/265) [`0bfed75`](https://github.com/thomasfosterau/effect-rdf/commit/0bfed75b225acccf88786302b236e2ce5f2f2a0f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The SPARQL server can gzip its responses. With `compress: true` (or `--compress` / `SPARQL_SERVER_COMPRESS` on the CLI), streamed and byte responses are gzipped, still streamed, for clients whose `Accept-Encoding` admits gzip, and every such response carries `Vary: Accept-Encoding`. It is off by default, for servers behind a proxy that compresses.

- [#258](https://github.com/thomasfosterau/effect-rdf/pull/258) [`3c682ec`](https://github.com/thomasfosterau/effect-rdf/commit/3c682ec171ead948f50220704fe437a984ff3e65) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The SPARQL server refuses cross-origin writes. An update or Graph Store write is answered `403` when its `Origin` is neither the server's own nor admitted by `cors.allowedOrigins`, or when the browser marks it `Sec-Fetch-Site: cross-site`, so a form on another site cannot change the store (CSRF). Requests without those headers and permissive CORS (`cors: true`) are unaffected. New: `Options.isCrossOriginWrite`.
  
  Breaking for `effect-sparql-server`: the command is now read-only unless given `--writable` (`SPARQL_SERVER_WRITABLE`), listens on `127.0.0.1` unless given `--host`, and bounds each query to 30 seconds and 100,000 results (`--timeout 0` and `--max-results 0` lift the limits). `--read-only` is still accepted and is the default; with `--writable` it is an error. `Cli.defaults` holds the defaults.

- [#256](https://github.com/thomasfosterau/effect-rdf/pull/256) [`37274b0`](https://github.com/thomasfosterau/effect-rdf/commit/37274b034aa475da192f4164352d6ca06c2e55ed) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Writers no longer let a term inject statements or query text. N-Triples, N-Quads, Turtle and TriG fail with `RdfSerializeError` on a literal whose language tag is not an RDF `LANGTAG` or whose direction is not `ltr`/`rtl`. `Generator` throws the new `Generator.GenerateError` for such a literal or for a variable name that is not a SPARQL `VARNAME`, and encodes blank-node labels that are not valid SPARQL labels. RDF/XML and the SPARQL XML and JSON results readers reject a malformed `xml:lang` (and JSON results an `its:dir` other than `ltr`/`rtl`). New: `LanguageTag.isLangTag`, `Lexical.isWritableLanguage`, `Lexical.isVarName`.

### Patch Changes

- [#263](https://github.com/thomasfosterau/effect-rdf/pull/263) [`792bec2`](https://github.com/thomasfosterau/effect-rdf/commit/792bec2dc3053e1d28688d7c280e00d72d65b22a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster pattern matching and serialisation. `Dataset.count` no longer builds the matching quads, `Dataset.match` skips index lookups that match every quad, and the in-memory SPARQL store streams matches instead of copying them. The Turtle writer's list detection is linear in the list's length, and the N-Triples writers validate each IRI term once and reuse its cached key.

- [#262](https://github.com/thomasfosterau/effect-rdf/pull/262) [`3556f4c`](https://github.com/thomasfosterau/effect-rdf/commit/3556f4ce4a95fa86fa75a85c117d0fd5a3920807) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - SPARQL evaluation is faster: `MINUS` looks up the right side through an index instead of scanning it for every solution, `ORDER BY … LIMIT` keeps only the top `offset + limit` solutions instead of sorting all of them, date and duration values are parsed once per literal, and string comparison takes a fast path without surrogates.

## 0.5.0

### Minor Changes

- [#253](https://github.com/thomasfosterau/effect-rdf/pull/253) [`cfb702f`](https://github.com/thomasfosterau/effect-rdf/commit/cfb702f2e6d12117a25103812e29fd0896b6a1e0) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Term.Literal` now always holds one of RDF 1.2's three literal shapes, and its hash agrees with `Equal`. The constructor normalises other combinations instead of storing them: a language tag sets the datatype to `rdf:langString` (or `rdf:dirLangString` with a direction), a direction without a tag is dropped, and `rdf:langString` / `rdf:dirLangString` without a tag become `xsd:string` (as `Term.literal` already did). Before, `new Term.Literal('x', xsd.integer, 'en')` equalled `Term.literal('x', 'en')` but hashed differently, so `HashSet`, `HashMap` and `Dataset` lookups could miss it. Code that read `datatype` off such a literal now sees the language-string datatype.
  
  Content negotiation follows RFC 9110 §12.5.1: `Serialization.negotiate` (and so `Results.negotiate`, `negotiateSerializer` and `SparqlServer`) gives each available type the quality of the most specific `Accept` range that matches it, so `text/turtle;q=0, */*` no longer returns Turtle, and a server with nothing acceptable answers 406. `Serialization.parseAccept` now keeps `q=0` entries (sorted last) and clamps `q` to `[0, 1]`; callers that treated every returned entry as acceptable should skip those with `q === 0`.

## 0.4.0

### Minor Changes

- [#187](https://github.com/thomasfosterau/effect-rdf/pull/187) [`56e31e1`](https://github.com/thomasfosterau/effect-rdf/commit/56e31e13d4fb1360a22e592c4485ba739f90cebb) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The optional `@thomasfosterau/effect-xml` peer is now `^0.2.0` (was `^0.1.0`): the RDF/XML reader reads effect-xml 0.2's `Option`-valued SAX events and error positions. **Breaking** for apps that install effect-xml 0.1: upgrade it to 0.2.

### Patch Changes

- [#172](https://github.com/thomasfosterau/effect-rdf/pull/172) [`26af0c3`](https://github.com/thomasfosterau/effect-rdf/commit/26af0c34df26807e2dc62cbbf7ad99dd2daaf435) Thanks [@dependabot](https://github.com/apps/dependabot)! - The optional `@thomasfosterau/effect-ext` peer, used by `/csvw` through `UriTemplate`, widens from `^0.2.0` to `^0.2.0 || ^0.3.0`; the CSVW suites pass on 0.3.1.

## 0.3.1

### Patch Changes

- [#173](https://github.com/thomasfosterau/effect-rdf/pull/173) [`82ed1b1`](https://github.com/thomasfosterau/effect-rdf/commit/82ed1b1566950f4deb12d87286ada5a44656cca1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Doc comments no longer cite issue numbers.

## 0.3.0

### Minor Changes

- [#157](https://github.com/thomasfosterau/effect-rdf/pull/157) [`9c1bbaf`](https://github.com/thomasfosterau/effect-rdf/commit/9c1bbaf7d5a8cfa9cca36401b843b830d00799c8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `/csvw`: discover metadata through `Link` headers and `/.well-known/csvm`, and expand URI templates with `@thomasfosterau/effect-ext`.
  
  - **New optional peer `@thomasfosterau/effect-ext` `^0.2.0`, needed by `/csvw` only** (imported through its `./UriTemplate` entry). A consumer of `/csvw` must now install it (`pnpm add @thomasfosterau/effect-ext`); no other subpath imports it. The private RFC 6570 implementation is gone: `aboutUrl`, `propertyUrl` and `valueUrl` templates expand through effect-ext, with the same results on every W3C case (a template that is not RFC 6570 syntax is still left as written).
  - **Metadata discovery follows "Model for Tabular Data and Metadata on the Web" §5.** After the user's metadata, `Processor.fromTabular` takes a document named by the tabular data file's `Link` header (`rel="describedby"`, no `type` or `application/csvm+json`, `application/ld+json` or `application/json`), then the locations in the site's `/.well-known/csvm` (URI templates, one per line, expanded with the file's `url`) or, when the site has none, the defaults `{+url}-metadata.json` and `csv-metadata.json`, then the embedded metadata. A located document that does not describe the file is ignored with a warning. `/csvw` still does no network I/O of its own.
  - **Breaking: the `Loader` service has a new member**, `linkHeader: (url) => Effect<Option<string>, LoadError>`, the `Link` header value of the response that served a table (`None` when it had none). `/.well-known/csvm` is read through the existing `document(url)` at `<origin>/.well-known/csvm`. Custom loaders must add `linkHeader`; `makeLoader` and `layerSources` take a third argument, `linkHeaders`, a record from table URL to `Link` header value (existing calls keep working). New export `Processor.linkedLocations`.
  - **Conformance:** the six HTTP tests of each W3C manifest (`test014`, `test016`, `test120`, `test122`, `test259`, `test260`) now run and pass: validation 282 / 282 (was 276 / 276 run, 6 skipped), CSV2RDF 270 / 270 (was 264 / 264) and CSV2JSON 270 / 270 (was 264 / 264), none skipped.

- [#159](https://github.com/thomasfosterau/effect-rdf/pull/159) [`296f14f`](https://github.com/thomasfosterau/effect-rdf/commit/296f14fe7ac20377eca93fe4abe902a144e8aed7) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Public maps and sets are Effect's immutable `HashMap` / `HashSet` instead of native `ReadonlyMap` / `ReadonlySet` (the `effect/avoid-native-object-helpers` lint rule is now an error).
  
  **Breaking.** Changed public types:
  
  | Module                      | Field                                                    | Was                                   | Now                               |
  | --------------------------- | -------------------------------------------------------- | ------------------------------------- | --------------------------------- |
  | `PrefixMap`                 | `PrefixMap.prefixes`                                     | `ReadonlyMap<string, string>`         | `HashMap<string, string>`         |
  | `Isomorphism`               | `bijection` result                                       | `Option<ReadonlyMap<string, string>>` | `Option<HashMap<string, string>>` |
  | `Xsd`                       | `numericDatatypes`                                       | `ReadonlySet<string>`                 | `HashSet<string>`                 |
  | `/shex` `Structure`         | `SchemaIndex.shapes`, `.tripleExprs`, `.descendants`     | `ReadonlyMap<string, …>`              | `HashMap<string, …>`              |
  | `/shacl` `Shapes`           | `ShapesGraph.index`                                      | `ReadonlyMap<string, Shape>`          | `HashMap<string, Shape>`          |
  | `/shacl` `Sparql`           | `Violation.bindings`                                     | `ReadonlyMap<string, GroundTerm>`     | `HashMap<string, GroundTerm>`     |
  | `/rdfxml` `Xml`             | `Element.inScopeNamespaces`                              | `ReadonlyMap<string, string>`         | `HashMap<string, string>`         |
  | `/rdfxml` `Xml`             | `DocumentType.entities`                                  | `ReadonlyMap<string, string>`         | `HashMap<string, string>`         |
  | `/sparql` `Algebra`         | `variables`, `certainVariables`, `expressionVariables`   | `ReadonlySet<string>`                 | `HashSet<string>`                 |
  | `/sparql/shacl` `Query`     | `optionalPrebound`                                       | `ReadonlySet<string>`                 | `HashSet<string>`                 |
  | `/sparql/sql` `Translation` | `CompiledQuery.locals`                                   | `ReadonlyMap<number, GroundTerm>`     | `HashMap<number, GroundTerm>`     |
  | `/sparql/sql` `Translation` | `CompiledQuery.localClasses`, `isRisky`'s `storeClasses` | `ReadonlySet<number>`                 | `HashSet<number>`                 |
  
  Migration: `map.get(k)` becomes `HashMap.get(map, k)` (an `Option`), `map.has(k)` / `set.has(a)` become `HashMap.has(map, k)` / `HashSet.has(set, a)`, `map.size` becomes `HashMap.size(map)`; both are still `Iterable`, so `[...map]` and `for … of` work.
  
  A `HashMap` has no insertion order. Writers that declare prefixes (Turtle, TriG, N3, RDF/XML, ShExC, XMP, JSON-LD contexts) now emit them sorted by prefix, and `PrefixMap.compact` breaks a tie between two prefixes for equally long namespaces by choosing the smaller prefix. `PrefixMap.entries` returns the entries sorted by prefix.

- [#153](https://github.com/thomasfosterau/effect-rdf/pull/153) [`4564569`](https://github.com/thomasfosterau/effect-rdf/commit/4564569c96f986a43f5acbd41b91f04dd3b42efe) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Patterns that arrive in the data are now matched in bounded time (a ReDoS fix). SPARQL `REGEX` / `REPLACE`, SHACL `sh:pattern`, ShEx `pattern`, CSVW string `format` and the N3 `string:matches` / `notMatches` / `replace` / `scrape` built-ins no longer compile their pattern with `new RegExp`: effect-rdf parses it and runs it on its own matcher, so `FILTER REGEX(?s, "^(a+)+$")` over a long literal takes time linear in the literal instead of pinning the thread, and the SPARQL server's time limit holds.
  
  - A pattern without back-references or lookahead costs at most (compiled size × input length) steps. One with a back-reference or lookahead runs under a step budget; running out is an expression error in SPARQL and a non-match in SHACL, ShEx, CSVW and N3.
  - A pattern that compiles to more than 10,000 instructions (counted repetition is expanded: `(a{100}){100}`), nests groups more than 200 deep, or uses lookbehind is rejected as invalid.
  - SPARQL and SHACL patterns now have the XPath / XML Schema meaning the specifications give them, as ShEx patterns already had: `\d`, `\w` and `\s` are the Unicode classes, `.` excludes only `\n` and `\r`, and `\i`, `\c`, class subtraction (`[a-z-[aeiou]]`) and `\p{IsGreek}` work. `\b`, `\B`, lookahead and the JavaScript character escapes are still accepted.
  - In a repeated group, an inner group keeps the text it last matched (as XPath has it) where JavaScript reset it on each iteration; this shows only in `$n` references of CSVW-style ECMAScript patterns and the N3 built-ins.
  
  **Breaking:** `/shacl`'s `Shapes.Constraint` member `Pattern` carries `test: (value: string) => boolean` in place of `regex: RegExp`, and `/sparql`'s `Functions.compileRegex` is no longer exported.

- [#161](https://github.com/thomasfosterau/effect-rdf/pull/161) [`16f3f83`](https://github.com/thomasfosterau/effect-rdf/commit/16f3f836376941d86d5bcfcbe5eefb97d7d49878) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Tagged error classes are now nominally branded (`Schema.TaggedError<Self, { readonly brand: unique symbol }>`): a structurally identical object is no longer assignable to an error class type such as `RdfParseError`, `ShExError` or `SparqlError`.
  
  Integer-valued error fields now use `Schema.Int` and reject `NaN`, `Infinity` and fractional values when decoded or constructed: `line` and `column` of `RdfParseError`, `XmlParseError` (`offset` too), `SparqlParseError` and `ResultsParseError`, and `status` of `HttpStatusError` and `ProtocolError`. ShEx JSON `mininclusive`, `minexclusive`, `maxinclusive` and `maxexclusive`, and the `TermCodec.integer` codec's schema, now use `Schema.Finite` and reject `NaN` and the infinities. `TermCodec.number`, `TermCodec.value` and the `xsd:double` / `xsd:float` codec keep `Schema.Number` because `NaN` and `INF` are valid XSD values.

- [#163](https://github.com/thomasfosterau/effect-rdf/pull/163) [`2724268`](https://github.com/thomasfosterau/effect-rdf/commit/2724268f6217642252323a75d65aa0a68e44c835) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Remove type assertions by making the types true.
  
  - `Sparql.Functions.BuiltInArgs`: `ReadonlyArray<GroundTerm> & { 0; 1; 2: GroundTerm }` becomes `ReadonlyArray<GroundTerm>`. Slots beyond a call's arity were never present; a custom `BuiltIn` now reads `GroundTerm | undefined` for each position.
  - `RdfJs`: `RdfJsQuad` positions are now the ones RDF allows (`subject: RdfJsSubject`, `predicate: RdfJsNamedNode`, `object: RdfJsObject`, `graph: RdfJsGraph`, were `RdfJsTerm`), so `fromQuad` no longer asserts them; a variable can no longer be typed into a quad. New exported types `RdfJsNamedNode`, `RdfJsBlankNode`, `RdfJsLiteral`, `RdfJsVariable`, `RdfJsDefaultGraph`, `RdfJsSubject`, `RdfJsObject`, `RdfJsGraph`.
  - `Term.toQuad`: a pair of overloads (no graph gives `Quad<S, P, O, DefaultGraph>`, a graph `G` gives `Quad<S, P, O, G>`) replaces the single generic signature `(self, graph?: G) => Quad<S, P, O, G>`.

### Patch Changes

- [#158](https://github.com/thomasfosterau/effect-rdf/pull/158) [`3191f0f`](https://github.com/thomasfosterau/effect-rdf/commit/3191f0fe9a30ad44bb171454456f3e706cd578d3) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Five positional parameters were renamed so they no longer shadow another export of their module (`Ast.negated`, `Ast.exists`, `QueryBuilder.bound`, n3 `Model.document` and `Model.hasStatement`); no call site changes.

- [#150](https://github.com/thomasfosterau/effect-rdf/pull/150) [`c83f38b`](https://github.com/thomasfosterau/effect-rdf/commit/c83f38bfa2dde8fd3c8015c58a516290badf8ae2) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Widen the `@thomasfosterau/effect-parse` peer to `^0.4.0 || ^0.5.0` (was `^0.4.0`, which on 0.x refuses 0.5). The grammars run unchanged on both lines: every unit and conformance test passes against effect-parse 0.4.1 and 0.5.0. A consumer already on effect-parse 0.5 (effect-bib, effect-document) no longer gets an unmet peer or a second copy with its own `Parser` / `Token` identities. `@thomasfosterau/effect-xml` 0.1.0 still declares effect-parse `^0.4.1` itself; its next release widens the same way.

## 0.2.0

### Minor Changes

- [#138](https://github.com/thomasfosterau/effect-rdf/pull/138) [`662413d`](https://github.com/thomasfosterau/effect-rdf/commit/662413dc47f28960ac21433dd9b4605dc4ca9157) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - JSON-LD: a new `rdfDirection: 'rdf-1.2'` mode for `toRdf`, `toQuads` and `parse` maps `@language` + `@direction` to an RDF 1.2 directional language-tagged string (`rdf:dirLangString`), so `parse(serialize(dataset), { rdfDirection: 'rdf-1.2' })` round-trips directional strings. It follows the JSON-LD 1.2 proposal (w3c/json-ld-syntax#488). It is opt-in, and the default is unchanged. `JsonLd.RdfDirection` names the option's values.

- [#128](https://github.com/thomasfosterau/effect-rdf/pull/128) [`d7935a7`](https://github.com/thomasfosterau/effect-rdf/commit/d7935a74b830c3f060c70bbe1089467abfbf70c7) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - RDF/XML, XMP and SPARQL XML results now read XML with [`@thomasfosterau/effect-xml`](https://www.npmjs.com/package/@thomasfosterau/effect-xml)'s tokenizer, the family's shared XML layer, instead of a private effect-parse grammar ([#13](https://github.com/thomasfosterau/effect-rdf/issues/13)).
  
  - **effect-rdf:** `@thomasfosterau/effect-xml` (`^0.1.0`) is a new **optional** peer, needed by `/rdfxml`, `/xmp` and `/sparql` (with `/sparql/shacl` and `/sparql/ai`). effect-xml requires `@thomasfosterau/effect-parse` `^0.4.1` itself, so those subpaths need both installed.
  - **effect-sparql-node:** `@thomasfosterau/effect-xml` is a new **required** peer.
  - **API and model unchanged.** `Xml`'s document model, `parse` / `parseResult`, `XmlParseError` (with `line` / `column`), `canonicalize` and the escapes stay the same, and so do `RdfXml` and `Xmp`. So do the limits: entity expansion 1,000,000 characters, entity nesting 64, element nesting 1,024.
  - **Error messages** for malformed XML are now effect-xml's wording, for example `Resource limit maxDepth (1024) exceeded at 1:3073`.
  - **`Xml.Position`** now counts offsets in the input as written (after any byte order mark), with `\r\n` and `\r` as line ends. Before, offsets counted the line-end-normalised text.
  - **`DocumentType.entities`** records the internal general entities as declared, with character references expanded.
  - **Conformance:** the W3C RDF 1.1 and RDF 1.2 RDF/XML tests (550 / 550) and the veraPDF XMP corpus (503 / 503) still all pass.

### Patch Changes

- [#132](https://github.com/thomasfosterau/effect-rdf/pull/132) [`c401d0f`](https://github.com/thomasfosterau/effect-rdf/commit/c401d0f8cac5b1aa65a13442c879961668f8d535) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Ship `CHANGELOG.md` in the published tarball, so the release notes can be read from `node_modules`.

- [#133](https://github.com/thomasfosterau/effect-rdf/pull/133) [`8fd49a8`](https://github.com/thomasfosterau/effect-rdf/commit/8fd49a85f35415a0678f5e323e73f0452a2a1f5e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Iri.isValid` and `Iri.isValidReference` run in linear time. A nested quantifier made a failing match exponential, so an IRI such as `http://example.com/vocabulary/./rel2##fragment-works` took seconds (ReDoS). They also follow RFC 3987 more closely: after an authority, the path must be empty or start with `/`, so `http://h:80x` is no longer accepted. `RdfXml.splitIri` is linear too, where it was quadratic in the IRI's length.

- [#135](https://github.com/thomasfosterau/effect-rdf/pull/135) [`f0de8a5`](https://github.com/thomasfosterau/effect-rdf/commit/f0de8a5a2b92dd211429f425df996a3b10188205) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - JSON-LD framing no longer overflows the stack on long chains. Framing embeds at most 256 levels, and a deeper chain fails with the new `JsonLdError` code `maximum nesting exceeded`. Any JSON-LD algorithm given input nested deeper than the stack allows now fails with the same code instead of a `RangeError` defect. Framing also copies values without `structuredClone`, whose native recursion overflowed first.

## 0.1.0

### Minor Changes

- [#75](https://github.com/thomasfosterau/effect-rdf/pull/75) [`3a8ae1c`](https://github.com/thomasfosterau/effect-rdf/commit/3a8ae1c165f0716a719057404bb578bca9df537c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Serialization` gains byte entry points and file helpers. `parseBytes` parses a `Stream<Uint8Array>` (strict UTF-8 across chunk boundaries, or a `charset`; a BOM is dropped; ill-formed bytes fail with a positioned `RdfParseError`), `parseBytesDocument` parses a whole document's bytes, and `serializeBytes` writes UTF-8. `readFile` / `writeFile` read and write RDF files through Effect's platform-agnostic `FileSystem` and `Path`, choosing the syntax by extension or media type from the `Formats` service (new: `serializerForExtension`). `/sparql`'s `Cli.load` now reads files through `FileSystem` (its `run` provides the Node layers).

- [#124](https://github.com/thomasfosterau/effect-rdf/pull/124) [`e7420ff`](https://github.com/thomasfosterau/effect-rdf/commit/e7420ffd0993847ba4733d210d62b4b6b83c8273) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Two new nested subpaths, each a barrel (`./<subpath>`) with one entry point per module (`./<subpath>/<Module>`), kept off the root barrel. They replace the separate `effect-csvw` and `effect-shacl` packages, which were never published; their modules are unchanged apart from the import path and the service keys, which follow it.

  - **`@thomasfosterau/effect-rdf/csvw`** (`Metadata`, `Datatype`, `Table`, `Report`, `Processor`, `Csv2Rdf`, `Csv2Json`): CSV on the Web over already-parsed tables. `Metadata` decodes and normalizes CSVW metadata documents into `Schema`-described table groups (with warnings for invalid properties and `MetadataError` for specification errors); `Table` reads a parsed table with its dialect, checks its embedded metadata for compatibility and annotates every cell (datatypes, number, date and boolean formats, `null`, `default`, `required`, `separator`, virtual columns, URI templates); `Processor` runs it all from a metadata or tabular data file through a `Loader` service (key `@thomasfosterau/effect-rdf/csvw/Loader`), validating primary and foreign keys, into a positioned `Report`; `Csv2Rdf` and `Csv2Json` convert the result in standard or minimal mode. Locating metadata through HTTP `Link` headers and `/.well-known/csvm` is not yet supported.
  - **`@thomasfosterau/effect-rdf/shacl`** (`Vocabulary`, `Shapes`, `Path`, `Validator`, `ValidationReport`, `Sparql`, `Message`): the SHACL Core validator, with the `Sparql.SparqlConstraintEvaluator` extension point that `@thomasfosterau/effect-rdf/sparql/shacl` implements. Its service keys are `@thomasfosterau/effect-rdf/shacl/Validator` and `@thomasfosterau/effect-rdf/shacl/Sparql/SparqlConstraintEvaluator`.

- [#123](https://github.com/thomasfosterau/effect-rdf/pull/123) [`dcafad2`](https://github.com/thomasfosterau/effect-rdf/commit/dcafad279bbdb6b7d4a5b342b60305c6c5d9198c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - New nested subpath `@thomasfosterau/effect-rdf/rdfjson` (and `@thomasfosterau/effect-rdf/rdfjson/RdfJson`), kept off the root barrel: RDF/JSON (`application/rdf+json`) on Effect `Schema`, with the `Serialization` parser, serializer and codec. It replaces the separate `effect-rdfjson` package, which was never published; the `RdfJson` module is unchanged apart from its import path.

- [#93](https://github.com/thomasfosterau/effect-rdf/pull/93) [`fad7ee6`](https://github.com/thomasfosterau/effect-rdf/commit/fad7ee62638f6c4748c8a58dc1ccbc678c9eeefb) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - New `Resource` module (`@thomasfosterau/effect-rdf/Resource`): map the resources of a `Dataset` to typed records with Effect `Schema`. `Resource.property(predicate, codec, { inverse?, languages? })` annotates a struct field with its predicate, `Resource.describe({ type?, id? })` gives the struct an `rdf:type` and an id field, and `Resource.list(codec)` reads an RDF collection. A field's cardinality comes from its schema (a plain codec: exactly one value; `Schema.optional`: at most one; `Schema.Array`: any number in `Term.Order`), and a struct-valued field is a nested resource. `Resource.decode`, `Resource.decodeAll` (every resource of the described type) and `Resource.encode` (to quads) fail with a `SchemaError` at the field's path; `Resource.schema(struct)` is the same mapping as a `Schema` from `{ dataset, subject }`.

- [#86](https://github.com/thomasfosterau/effect-rdf/pull/86) [`424de4a`](https://github.com/thomasfosterau/effect-rdf/commit/424de4ad243935f505db4d3e63c5a8a70a3566ff) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Dataset.toGraph` converts a dataset to an `effect/Graph` directed graph (subjects and objects as nodes, quads as predicate-labelled edges; optionally restricted to some predicates or one named graph, with or without literal nodes) together with the term → node-index map, for topological order, cycle detection, shortest paths and the other `Graph` algorithms; `Dataset.fromGraph` converts back.

- [#24](https://github.com/thomasfosterau/effect-rdf/pull/24) [`f8f7598`](https://github.com/thomasfosterau/effect-rdf/commit/f8f7598d85ea8e7069c6a87a9b14a4a4ab6ff75a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Require `@thomasfosterau/effect-parse` `^0.2.0` (was `^0.1.0`). The peer range moves to the 0.2 line, so a consumer must upgrade its own `@thomasfosterau/effect-parse` with these packages. The grammars now compile with `Compiler.jit` (0.2.0 removed `Parser.compile`), and the SPARQL grammar matches each token kind as a compiled token set instead of an interpreted hook, which speeds up query and update parsing; error messages are unchanged.

- [#50](https://github.com/thomasfosterau/effect-rdf/pull/50) [`eef91e7`](https://github.com/thomasfosterau/effect-rdf/commit/eef91e7187c1c1ca902d2803cc350632c447f4af) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Require `@thomasfosterau/effect-parse` `^0.4.0` (was `^0.2.0`), the version the grammars are built and tested against. On 0.x a caret range admits only its own minor line, so `^0.2.0` would have refused 0.4. A consumer must upgrade its own `@thomasfosterau/effect-parse` along with these packages.

- [#23](https://github.com/thomasfosterau/effect-rdf/pull/23) [`b4d704c`](https://github.com/thomasfosterau/effect-rdf/commit/b4d704cd8d4b48d8a47413e90cef46366ff6b1cf) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - New subpath `@thomasfosterau/effect-rdf/xmp`: XMP (ISO 16684-1) packets as RDF — packet scanning, unwrapping and padding; the XMP data model over a `Dataset` (simple values, structures, `rdf:Bag` / `rdf:Seq` / `rdf:Alt` arrays, qualifiers); a serializer for the canonical XMP form; typed accessors for Dublin Core, XMP Basic, XMP Rights, XMP Media Management, PDF, PDF/UA and PDF/A (identification and extension schemas); and XMP extraction from JPEG (with Extended XMP) and PNG files. `@thomasfosterau/effect-rdf/rdfxml` gains `RdfXml.parseDocument`, which reads RDF/XML from an already-parsed `Xml.Document`.

- [#19](https://github.com/thomasfosterau/effect-rdf/pull/19) [`7fc6de8`](https://github.com/thomasfosterau/effect-rdf/commit/7fc6de832606e5765c196f1495e0607f23af0f7e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Initial release of the effect-rdf family on Effect 4 (peer `effect` `>=4.0.0-rc.118`): the RDF 1.2 data model (`@thomasfosterau/effect-rdf`); N-Triples / N-Quads, Turtle / TriG, Notation3, JSON-LD 1.1, RDF/XML and RDF/JSON syntaxes; the SPARQL 1.1 / 1.2 engine with its SQL storage backend, Protocol server and client; and SHACL Core, SHACL-SPARQL and ShEx 2.1 validation. Each package README states its W3C conformance results.

- [#125](https://github.com/thomasfosterau/effect-rdf/pull/125) [`2dba0a9`](https://github.com/thomasfosterau/effect-rdf/commit/2dba0a9acb4894c9050321d738b69e9e99d71e89) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - effect-rdf is now the whole toolkit in one package. The syntax, SPARQL and ShEx packages (`effect-ntriples`, `effect-turtle`, `effect-n3`, `effect-jsonld`, `effect-rdfxml`, `effect-xmp`, `effect-shex`, `effect-sparql`, `effect-sparql-sql`; never published) are nested subpaths, each a barrel (`./<subpath>`) with one entry point per module (`./<subpath>/<Module>`), none of them on the root barrel:

  - `@thomasfosterau/effect-rdf/ntriples`, `/turtle`, `/n3`, `/jsonld`, `/rdfxml`, `/xmp` and `/shex`;
  - `@thomasfosterau/effect-rdf/sparql` (the engine, results formats, typed builder, the platform-neutral Protocol / Graph Store server `SparqlServer` with `handler`, `layerRoutes` and `layerServe`, the `Testing` harness and the client), with `/sparql/shacl` and `/sparql/ai` nested below it;
  - `@thomasfosterau/effect-rdf/sparql/sql`: the driver-agnostic SQL store (`Dialect` for SQLite and PostgreSQL, `SqlStore`, `Translation`) on `effect/sql` only. `SqlStore.layerSqlite` is gone: provide a `SqlClient` (for example `@effect/sql-sqlite-node`'s) to `SqlStore.layer`. A store layer for a specific driver is a package of its own, `@thomasfosterau/effect-sparql-<driver>`.

  The Node server (`SparqlServer.layer`, `layerMemory`, `ServeOptions`), the CLI and `SparqlApi` / `SparqlApiBuilder` / `SparqlApiClient` move to `@thomasfosterau/effect-sparql-node`, and `Testing.makeApiClient` becomes its `SparqlApiBuilder.makeTestClient`. Service keys follow the import paths (`@thomasfosterau/effect-rdf/sparql/SparqlEngine`, `@thomasfosterau/effect-rdf/jsonld/DocumentLoader`, …).

  `effect` stays a `^4.0.0` peer. `@thomasfosterau/effect-parse` (`^0.4.0`) is an optional peer, needed only by the syntax and SPARQL-parser subpaths: the root entry, `/rdfjson`, `/csvw`, `/shacl` and `/sparql/sql` never import it. effect-rdf has no runtime dependencies.

- [#79](https://github.com/thomasfosterau/effect-rdf/pull/79) [`82a22d7`](https://github.com/thomasfosterau/effect-rdf/commit/82a22d70e823a80ae29c50c64c32fb0e223b4963) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `RdfXml.parseQuads` parses a document into its statements in document order, with its prefixes and base, without building a dataset (as `Turtle.parseQuads` and `NTriples.parseQuads` do). RDF/XML parsing is faster too: the XML parser checks and splits each distinct qualified name once per document, and the RDF/XML conversion builds each name's IRI once. `RdfXml.parseQuads` reads the synthetic benchmark document about 10% faster than rdfxml-streaming-parser.

- [#123](https://github.com/thomasfosterau/effect-rdf/pull/123) [`dcafad2`](https://github.com/thomasfosterau/effect-rdf/commit/dcafad279bbdb6b7d4a5b342b60305c6c5d9198c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - New nested subpath `@thomasfosterau/effect-rdf/sparql/ai` (and `…/ai/Tools`, `…/ai/Mcp`), kept off the root barrel: knowledge-graph tools for `effect/ai`. `Tools` defines `sparql_query`, `describe_resource`, `list_classes`, `list_properties`, `search_labels` and an opt-in `sparql_update`, as the read-only `toolkit` and `toolkitWithUpdate`, with handler layers over the `SparqlEngine` (row limits, timeouts, `SERVICE` refused by default, failures returned to the model); `Mcp` registers them with an `McpServer`. It replaces the separate `effect-sparql-ai` package, which was never published, and adds no dependency to this package. RDF/JSON now comes from `@thomasfosterau/effect-rdf/rdfjson`, so this package no longer depends on `effect-rdfjson`.

- [#124](https://github.com/thomasfosterau/effect-rdf/pull/124) [`e7420ff`](https://github.com/thomasfosterau/effect-rdf/commit/e7420ffd0993847ba4733d210d62b4b6b83c8273) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - New nested subpath `@thomasfosterau/effect-rdf/sparql/shacl` (and `…/shacl/Evaluator`, `…/shacl/Query`), kept off the root barrel: SHACL-SPARQL on this engine, the `Sparql.SparqlConstraintEvaluator` for `@thomasfosterau/effect-rdf/shacl` (`sh:sparql` constraints, SPARQL-based constraint components and SHACL-AF SPARQL targets). It replaces the separate `effect-shacl-sparql` package, which was never published, and adds no dependency to this package.

- [#71](https://github.com/thomasfosterau/effect-rdf/pull/71) [`6337464`](https://github.com/thomasfosterau/effect-rdf/commit/63374649a8547e82755c2cbb3d02699fc4b91a5f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Term, quad and dataset schemas derive arbitraries (`toCodecArbitrary`), so `Arbitrary.schema(Term.TermSchema)`, `Dataset.DatasetSchema` and `@effect/vitest`'s `it.prop` generate realistic RDF 1.2 values: pooled IRIs that collide across quads, BCP 47 language tags, both base directions, valid lexical forms for common XSD datatypes, triple terms (as objects) nested up to two deep, and datasets of up to a dozen quads with named graphs.

- [#68](https://github.com/thomasfosterau/effect-rdf/pull/68) [`6d7544a`](https://github.com/thomasfosterau/effect-rdf/commit/6d7544a11e3e4b7347ba206a3a7f980321da6f03) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The term ⇄ JS value codecs move from `@thomasfosterau/effect-rdf/sparql/TermSchema` into core as `@thomasfosterau/effect-rdf/TermCodec`, so decoding a `Dataset`'s objects, SHACL / ShEx results or XMP values no longer needs the SPARQL engine; `/sparql`'s `TermSchema` re-exports it unchanged. New codecs: `dateTime` (to Effect `DateTime.Utc`, or `DateTime.Zoned` when the lexical form has an offset), `double` and `float` (keeping their datatype), `localized` (a string with an optional language tag and direction) and `typedOneOf` (any of several datatypes, restoring the literal on encode).

- [#65](https://github.com/thomasfosterau/effect-rdf/pull/65) [`a282f22`](https://github.com/thomasfosterau/effect-rdf/commit/a282f22528c4616e82cd51ff004ecc32af330cf6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Term, quad and dataset schemas gain JSON codecs (`toCodecJson`), so RDF values pass through `Schema.toCodecJson` (RPC, `HttpApi`, persistence, `effect/ai`) and `Schema.toJsonSchemaDocument`. The new `TermJson` module holds the JSON shape — the SPARQL 1.2 JSON results term, moved from `/sparql`'s `Results` (which re-exports it unchanged), extended with variables and the default graph — and `Term` gains `toJson`, `fromJson`, `quadToJson`, `quadFromJson` and `isWellFormed`. A dataset encodes as its quads in sorted order. `effect-rdf/shacl`'s `ValidationReportSchema` and `/n3`'s `Model` schemas (formulas, collections, statements) gain JSON codecs too.

- [#66](https://github.com/thomasfosterau/effect-rdf/pull/66) [`cab9945`](https://github.com/thomasfosterau/effect-rdf/commit/cab9945e62857000f608ee563b0770ee59e49ff1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Term` gains Effect typeclass instances: `Order` and `QuadOrder` (the `compare` / `compareQuads` orderings) and `Equivalence` / `QuadEquivalence`. `Iri` gains `isValidReference` and the `IriSchema` / `IriReferenceSchema` string schemas (JSON Schema `format: "iri"` / `"iri-reference"`). The new `LanguageTag` module checks BCP 47 well-formedness (`isWellFormed`), normalises tags (`normalize`) and provides `LanguageTagSchema`.

- [#80](https://github.com/thomasfosterau/effect-rdf/pull/80) [`767bcd8`](https://github.com/thomasfosterau/effect-rdf/commit/767bcd84e956ce0fea4888208dd9c39c88412968) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Tracing spans on the public, coarse-grained operations: every syntax's `parse` / `parseStream` / `serialize` / `serializeStream` (`Turtle.parse`, `NQuads.serializeStream`, …, with the format, media type, input length and quad or output counts), `SparqlEngine.query` / `update` (query form and operation count; the query text only with the new `EngineOptions.traceQueryText`), `Shacl.validate`, `ShEx.validate`, `Reasoner.reason` and `DocumentLoader.load`. Core's `Serialization` gains `SpanTarget` and the `withParseSpan`, `withSerializeSpan` and `withStreamSpan` combinators the syntax packages use.

- [#64](https://github.com/thomasfosterau/effect-rdf/pull/64) [`08f6ccd`](https://github.com/thomasfosterau/effect-rdf/commit/08f6ccd012b4f6ac67335d0e2df71025e0fccc7a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster parsing of Turtle-family documents. `Iri.resolve` returns an absolute reference without dot segments after a single character scan, instead of matching it with regular expressions (N-Triples-style Turtle parses about 35% faster). The new `Grammar.dottedRun` (N-Triples) matches the language of `dottedTail` over a character class while scanning each run of the class in one compiled loop; `BLANK_NODE_LABEL`, `PN_PREFIX` and `PN_LOCAL` use it, so the Turtle, TriG, N3, SPARQL and ShExC grammars no longer call a function per character of a name.

- [#77](https://github.com/thomasfosterau/effect-rdf/pull/77) [`5bcfc83`](https://github.com/thomasfosterau/effect-rdf/commit/5bcfc83732618ddc2914eaa798b5cbbbe8a777c1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Validation schemas report structured issues. `/shex` gains `Validator.schema(validator, shapeMap | { node, shape })`, a `Dataset` → `Dataset` filter like SHACL's, and `Validator.formatResult`. Both packages' `Validator.schema` now fail with a `SchemaIssue.Composite` holding one `InvalidValue` per failing result, whose `message` annotation is the formatted result and whose `result` annotation is the result itself. SHACL's `Validator.schema` (`@thomasfosterau/effect-rdf/shacl`) takes a `failOn` severity option and by default fails only on `sh:Violation` results (it used to fail on any result, warnings included); `ValidationReport.formatResult` formats one result.

- [#27](https://github.com/thomasfosterau/effect-rdf/pull/27) [`bd7b393`](https://github.com/thomasfosterau/effect-rdf/commit/bd7b393cbcc2cf8e7d0936206d164469d12928e5) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `/xmp` reads more of the XMP found in files: `Packet.find` / `findAll` find UTF-32 packets (either byte order; `Packet.Encoding` gains `'utf-32be'` and `'utf-32le'`), and `Extract.png` inflates a zlib-compressed `iTXt` chunk with the platform's `DecompressionStream`, up to `maxXmpBytes` (default `Extract.DEFAULT_MAX_XMP_BYTES`, 4 MiB) so a deflate bomb fails instead of exhausting memory (`Extract.pngResult`, which is synchronous, still fails on one, now saying to use `Extract.png`). New `Photoshop`, `Exif` and `Tiff` modules give typed getters and setters for those schemas' common properties.

### Patch Changes

- [#104](https://github.com/thomasfosterau/effect-rdf/pull/104) [`8985f20`](https://github.com/thomasfosterau/effect-rdf/commit/8985f20a395f78a2e35aa62abaae78e109e748cf) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Term.mapTerms` now checks what its function returns: a result that cannot stand in its position (a literal for a subject, say) leaves the original term there, where it used to build an ill-formed statement. `PrefixMap.make`'s record form is now spelled `Record.ReadonlyRecord<string, string>` in the declarations (same type). Internals of both packages are rewritten onto Effect collections, `Option` and refinements instead of loops, casts, non-null assertions and direct tag checks; results are unchanged.

- [#81](https://github.com/thomasfosterau/effect-rdf/pull/81) [`85ddfa9`](https://github.com/thomasfosterau/effect-rdf/commit/85ddfa9fbad286e8bda116c2fe4b1bd9c4749651) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - IRIs, blank nodes, variables and literals hash their parts instead of their N-Triples key, so hashing a term (as an Effect `HashSet` or `HashMap` does) no longer builds its key. Equal terms still have equal hashes; the hash values themselves change.

- [#99](https://github.com/thomasfosterau/effect-rdf/pull/99) [`3cb843f`](https://github.com/thomasfosterau/effect-rdf/commit/3cb843f9f71f82ce31f6e9f6c0c51951a0fd165b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Iterating a dataset made by `Dataset.fromIterable` (every format's `parse` result) for the first time is faster: its duplicates are found using the terms' own cached hashes, so a node shared between statements, such as an RDF/XML description's subject, is hashed once rather than once per statement.

- [#121](https://github.com/thomasfosterau/effect-rdf/pull/121) [`c94fd3a`](https://github.com/thomasfosterau/effect-rdf/commit/c94fd3a78fef89e14be47599d251320c746e0798) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Fix `Dataset` keeping a stale index on `effect` 4.0.x: after a dataset had been matched, `add` / `remove` / `mutate` could leave its pattern index unchanged, so `match` (and anything built on it, such as `Resource.decode`'s cycle check) missed the new quads. 4.0.x's `HashMap.set` keeps an existing value that is `Equal.equals` to the new one, and the index batch stored each inner map before changing it; it now stores them once the batch is done.

- [#121](https://github.com/thomasfosterau/effect-rdf/pull/121) [`c94fd3a`](https://github.com/thomasfosterau/effect-rdf/commit/c94fd3a78fef89e14be47599d251320c746e0798) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Declare the `effect` peer as `^4.0.0` (was `>=4.1.0`), per the peer-range policy: none of these packages has a dependency that requires a newer Effect, and the type gate and unit suites (conformance included) pass with `effect` 4.0.0.

- [#85](https://github.com/thomasfosterau/effect-rdf/pull/85) [`be13daa`](https://github.com/thomasfosterau/effect-rdf/commit/be13daab784cd10dbb4de659afe1ee8ee8aa1db9) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `RdfXml.parse` carries the `RdfXml.parse` tracing span again (it had landed on `parseQuads`, whose result has no dataset, which broke the type check).

- [#78](https://github.com/thomasfosterau/effect-rdf/pull/78) [`63d2cc7`](https://github.com/thomasfosterau/effect-rdf/commit/63d2cc71d95efff2e84f691721a26db0e1fa1084) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster JSON-LD to RDF. The conversion validates each distinct IRI (property, type, datatype or node) once per document and reuses its `NamedNode`, instead of running the IRI regular expression for every occurrence, and `Term.mapTerms` returns a quad or triple unchanged (the same object, with any key already computed) when every term maps to itself, so relabelling blank nodes no longer copies the quads that have none. `JsonLd.parse` runs about 15% faster on the synthetic benchmark, within 10% of jsonld.js `toRDF` (which builds no dataset).

- [#69](https://github.com/thomasfosterau/effect-rdf/pull/69) [`47ee66a`](https://github.com/thomasfosterau/effect-rdf/commit/47ee66a187a71d429c213f50c2bcaf92a5463e9e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster JSON-LD expansion: the matcher that expands keyword keys (13.4 of the expansion algorithm) is built once instead of once per JSON object, with what it reads from the object passed in. `JsonLd.parse` runs about 30% faster on the synthetic benchmark, level with jsonld.js `toRDF`.

- [#109](https://github.com/thomasfosterau/effect-rdf/pull/109) [`bb36247`](https://github.com/thomasfosterau/effect-rdf/commit/bb362471c7ee385626cca4d6da598507e6dca614) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Internals rewritten on Effect's `Array`, `Record`, `Option`, `MutableHashMap` and `MutableHashSet` helpers instead of loops, native `Map` / `Set`, casts and non-null assertions; expansion, compaction, flattening, framing and RDF conversion output is unchanged. The second parameter of `JsonLd.frame` is now named `frameInput` (it shadowed the function's own name).

- [#67](https://github.com/thomasfosterau/effect-rdf/pull/67) [`23158ee`](https://github.com/thomasfosterau/effect-rdf/commit/23158eebc03de4084c627050d747f15fb123f83c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster dataset construction and RDF/XML parsing. A `Dataset` builds its subject, predicate, object and graph indexes the first time it is matched rather than on every insert, and keeps them up to date from then on, updating inner index maps in place within a batch. Building a dataset from parsed quads is about 7× faster, which speeds up every format's `parse` (JSON-LD 2.2×, RDF/XML 2.7× on the synthetic benchmarks). `Dataset.mutate` looks each quad up once instead of twice. The XML parser finds line numbers incrementally, scans for line starts with `indexOf`, and checks short start tags for duplicate attributes without allocating sets. RDF/XML reuses one `NamedNode` per element name, attribute name and datatype.

- [#89](https://github.com/thomasfosterau/effect-rdf/pull/89) [`d678809`](https://github.com/thomasfosterau/effect-rdf/commit/d6788095c940d69ad390168abe52b6c8fa361c3a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Dataset.fromIterable` (which every format's `parse` uses) keeps the quads it is given. Iterating such a dataset, or reading its `size`, yields its distinct quads in the order first given (found by structural hashes, without building keys or the persistent map); the persistent quad set is built only when a lookup, match or update needs it. Equality and contents are unchanged; the iteration order of these datasets is now document order rather than hash order. Parse spans now record the number of statements parsed as `rdf.quads` (a statement the document repeats is counted each time) rather than the distinct quads, so tracing does not build the set either. `RdfXml.parse` and `JsonLd.parse` now run level with rdfxml-streaming-parser and jsonld.js on the synthetic benchmarks.

- [#103](https://github.com/thomasfosterau/effect-rdf/pull/103) [`3c78ccb`](https://github.com/thomasfosterau/effect-rdf/commit/3c78ccbe0753fd404a7ddd098b6afb0e1fe72f4e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster N3 parsing: a prefixed name that is plain ASCII (a prefix without dots, and no `%`, `\` or non-ASCII character) is scanned by hand rather than by the general grammar, which reads it as before otherwise. `N3.parse` runs about 10% faster on the synthetic benchmark, level with N3.js. The only observable difference is in some syntax error messages right after such a name: the characters that could have continued the name are no longer listed among what was expected.

- [#81](https://github.com/thomasfosterau/effect-rdf/pull/81) [`0e3a46e`](https://github.com/thomasfosterau/effect-rdf/commit/0e3a46e1c018a083bbf118511e75111cba6e03b2) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster N3 parsing, with unchanged results and errors. The parser builds the model as its grammar reads, instead of building a syntax tree and walking it afterwards, and makes one `NamedNode` per IRI (prefixed names cached by namespace and local name). Quantifier scopes exist only for formulas that use `@forAll` / `@forSome`. `Model.Formula` removes duplicate statements the first time its statements are read rather than when it is made, finding them by structural hashes in an open-addressing table and comparing keys only when two hashes are equal; statements, collections and formulas now hash their parts (a formula, the sum of its statements' hashes) instead of their keys. `N3.parse` runs about 1.9× faster on the synthetic benchmark (about 1.5× including the first read of the statements).

- [#96](https://github.com/thomasfosterau/effect-rdf/pull/96) [`6decea0`](https://github.com/thomasfosterau/effect-rdf/commit/6decea0719eabb3f73754399b8f00e5fc9be3290) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster N3 parsing: a verb is no longer tried as each of the keywords `a`, `has` and `is` (each read as a bare word) and as `<=` / `<-` (each attempting an IRI reference) before it is read as a path; the parser first checks the character those alternatives start with. `N3.parse` runs about 20% faster on the synthetic benchmark.

- [#114](https://github.com/thomasfosterau/effect-rdf/pull/114) [`7d5c493`](https://github.com/thomasfosterau/effect-rdf/commit/7d5c4932543805c813ec0711963d4b7476072b9e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Internals rewritten on Effect's `Array`, `Iterable`, `Option`, `MutableHashMap` and `MutableHashSet` helpers and plain refinements instead of loops, native `Map` / `Set`, casts, non-null assertions, direct tag checks and per-term `Match` dispatch. Parsing (results, error messages and positions), serialising, the dataset `Mapping`, `Isomorphism` and the `Reasoner` give the same results; the model walks (`isGround`, `variables`, `mapTerms`), `Mapping.toDataset` and `Isomorphism.isomorphic` are faster. The published declarations are unchanged.

- [#91](https://github.com/thomasfosterau/effect-rdf/pull/91) [`6baf773`](https://github.com/thomasfosterau/effect-rdf/commit/6baf773d3a75decba5b771e8854f66997261c6a8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster first read of an N3 formula's statements. Removing duplicate statements now compares terms by identity, then by cached hash, then part by part (only IRIs, literals, blank nodes and variables by key), instead of building the keys of every formula a rule contains; and the parser makes one node per quick variable name, so the copies of a rule compare by identity. Reading a parsed document's statements takes about a third of the time it did.

- [#72](https://github.com/thomasfosterau/effect-rdf/pull/72) [`6c2d920`](https://github.com/thomasfosterau/effect-rdf/commit/6c2d920531b9963a5dc558b88f2d3984a69849c3) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster N-Triples and N-Quads parsing. An IRI with no escapes or disallowed characters is read with one `indexOf` and one regex test instead of a check per character, and a document without carriage returns is split into lines with a plain string split. `NTriples.parseQuads` runs about 40% faster on the synthetic benchmark (50 MB/s, against N3.js's 37 MB/s). Regular expressions in per-term predicates (`Iri.isAbsolute`, `Lexical.isAbsoluteIri`, `Xml.isWhitespace` and two JSON-LD helpers) are hoisted to module constants, so they no longer allocate a `RegExp` per call.

- [#26](https://github.com/thomasfosterau/effect-rdf/pull/26) [`ea22360`](https://github.com/thomasfosterau/effect-rdf/commit/ea2236084cc473130a73ecf9bbcea34e207be0d3) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster parsing, with unchanged results and errors. `Iri.resolve` returns an absolute reference without dot segments as it is and reuses the last base's parsed parts, and `Iri.removeDotSegments` returns a path without dot segments unchanged (the N-Triples-like Turtle benchmark runs about twice as fast). `Term.escapeIri` no longer builds its regexes per call. The SPARQL grammar's token peeks are compiled token sets, and ShEx `ShapeMap.parse` / `parseTerm` compile their grammars once instead of wrapping them per call.

- [#106](https://github.com/thomasfosterau/effect-rdf/pull/106) [`b221240`](https://github.com/thomasfosterau/effect-rdf/commit/b2212401f83c950391cab1f92bf36419599e4ee8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `RdfXml.serialize` no longer overflows the call stack on large graphs (more than about 100,000 output lines): the document's lines were passed to `push` as arguments. The XML and RDF/XML parsers and the serializer are rewritten onto Effect collections, `Option` and refinements instead of loops, casts, non-null assertions and direct tag checks; their results and errors are unchanged, and an element's position is now found when its start tag is read. Parsing a large document is about 20% faster as XML and 10% faster as RDF/XML; serialising is unchanged.

- [#76](https://github.com/thomasfosterau/effect-rdf/pull/76) [`0c210bb`](https://github.com/thomasfosterau/effect-rdf/commit/0c210bb321ee0c667559fa6b66c0500f419b6f55) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster RDF/XML parsing. `RdfXml.parse` converts each node element of an `rdf:RDF` document as soon as the XML parser closes it and then lets it go, instead of building the whole XML tree first, so the tree never outlives the young generation of the garbage collector. Results, prefixes, blank node labels and errors are unchanged (an XML error anywhere still takes precedence over an RDF/XML one), and a differential test checks this against the whole-document path on every W3C RDF/XML test. The synthetic benchmark runs about 15–25% faster.

- [#87](https://github.com/thomasfosterau/effect-rdf/pull/87) [`56991c7`](https://github.com/thomasfosterau/effect-rdf/commit/56991c75c91de769946f56f6674b9fa93ea08983) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - SHACL `Path.predicate`'s parameter (`@thomasfosterau/effect-rdf/shacl`) is now named `iri` in the emitted declarations (it no longer shadows the `predicate` export).

- [#102](https://github.com/thomasfosterau/effect-rdf/pull/102) [`43e8070`](https://github.com/thomasfosterau/effect-rdf/commit/43e8070cabe72340d424789cf97cbc53a5598078) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Internals rewritten on Effect's `Array`, `Option`, `Result`, `MutableHashMap` and `MutableHashSet` helpers instead of loops, native `Map` / `Set`, casts and non-null assertions; validation reports, RDF/JSON and XMP output are unchanged. A SHACL-SPARQL prefix declaration whose name is an `Object.prototype` member (such as `constructor`) is now read like any other prefix.

- [#101](https://github.com/thomasfosterau/effect-rdf/pull/101) [`7535550`](https://github.com/thomasfosterau/effect-rdf/commit/75355509761064f0a612e8380c0fabcd568e5e29) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The ShExR reader now checks IRI, literal and language stem / stem-range values against the ShExJ schema: a malformed `sx:IriStem` and the like fails with a `ShExRError` instead of producing invalid ShExJ. `SemAct.make`'s handler record is now spelled `Record.ReadonlyRecord<string, …>` in the declarations (same type). Internals are rewritten onto Effect collections and `Option`; parsing is about 10% and validation about 11% slower.

- [#113](https://github.com/thomasfosterau/effect-rdf/pull/113) [`80ff70d`](https://github.com/thomasfosterau/effect-rdf/commit/80ff70dff12cad0cc904fd5527f56efe585a7643) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The query engine's internals (lexer, parser, generator, translation, optimizer, evaluator, expression and function library, results formats, store and query builder) are rewritten on Effect's `Array`, `Iterable`, `Option`, `Predicate`, `Record` and `MutableHashMap` helpers instead of loops, native `Map` / `Set`, direct `_tag` checks, casts and non-null assertions, and the per-solution paths (expression evaluation, pattern matching, joins, results serialization) dispatch with plain branches instead of `Match`. Parsing and its error positions, the generated text, the algebra, query and update results and the results formats are unchanged (a differential run over every W3C query, update and evaluation test matches the code before this change). An XML results binding with no term now fails with `Missing term in binding` rather than a JavaScript `TypeError` message.

- [#111](https://github.com/thomasfosterau/effect-rdf/pull/111) [`938253e`](https://github.com/thomasfosterau/effect-rdf/commit/938253e932bdc97c2deb23619dbc5c519b1d3e26) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The protocol client and server modules (`ResultsStream`, `SparqlClient`, `SparqlServer`, `GraphStore`, `Protocol`, `Federation`, `ServiceDescription`, `Options`, `ServerFormats`, `ClientFormats`, `ClientErrors`) are rewritten onto Effect collections, `Option` and tag guards, without loops, casts or non-null assertions. The incremental JSON results parser now scans whole tokens (and whole strings) at a time instead of one character at a time. No public API or behaviour changes; the emitted declarations differ only in the order of union members.

- [#105](https://github.com/thomasfosterau/effect-rdf/pull/105) [`55b85c0`](https://github.com/thomasfosterau/effect-rdf/commit/55b85c07182646043f3b84f581ead928cab98d54) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Internals rewritten onto Effect collections and `Option` (absent values become SQL `NULL` only when parameters are bound); the generated SQL is byte-identical. Two defect paths fail more clearly: an operator missing an argument is declined as unsupported (the engine evaluates it) instead of raising a `TypeError`, and a stored id that decodes to the wrong kind of term raises `StoreError` instead of being mis-typed.

- [#110](https://github.com/thomasfosterau/effect-rdf/pull/110) [`5eb0e1e`](https://github.com/thomasfosterau/effect-rdf/commit/5eb0e1eb789862af0e85a46332aacec4cdec07aa) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Internals rewritten on Effect's `Array`, `Iterable`, `Option`, `MutableHashMap` and `MutableHashSet` helpers instead of loops, native `Map` / `Set`, casts and non-null assertions. Parsing, error messages and positions, streaming and the Turtle / TriG output are unchanged, and so are the published declarations (apart from the order of their imports).

- [#47](https://github.com/thomasfosterau/effect-rdf/pull/47) [`8072121`](https://github.com/thomasfosterau/effect-rdf/commit/8072121863c993b4a866efb2db91882ffbfda148) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `QueryBuilder`'s declarations drop type arguments that only restated their defaults (`Term.Variable<string>` is now `Term.Variable`, `Alias<N, false>` is now `Alias<N>`). The types are unchanged.

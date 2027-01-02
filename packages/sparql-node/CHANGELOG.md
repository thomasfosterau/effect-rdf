# @thomasfosterau/effect-sparql-node

## 0.10.0

### Minor Changes

- [#341](https://github.com/thomasfosterau/effect-rdf/pull/341) [`dda9c0b`](https://github.com/thomasfosterau/effect-rdf/commit/dda9c0b5d4a35b2ebcfa63b4cf67c99d87433d9a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `NodeSparqlServer.layerMemory` takes `workers`, and `effect-sparql-server` takes `--workers` (`SPARQL_SERVER_WORKERS`): the number of worker threads to run queries on, so that heavy queries run in parallel and light ones don't wait behind them. Each worker holds a copy of the data, and sees every update before the update is answered. The default, `0`, changes nothing.

### Patch Changes

- Updated dependencies [[`28cb2af`](https://github.com/thomasfosterau/effect-rdf/commit/28cb2afda720c0544f9aaa8e4dd82733035854e3), [`fe65cea`](https://github.com/thomasfosterau/effect-rdf/commit/fe65ceab4e6067cd7ef63b38e7def610535d643b), [`f0b0c2a`](https://github.com/thomasfosterau/effect-rdf/commit/f0b0c2a3e3d962aff73715af4732c7d23ab7fb73), [`7322bc2`](https://github.com/thomasfosterau/effect-rdf/commit/7322bc2070936955abd4469f147bc29243bc53c5), [`17c73e0`](https://github.com/thomasfosterau/effect-rdf/commit/17c73e02331a7fede9d3f5f829ccdc88b9b335c2)]:
  - @thomasfosterau/effect-rdf@0.10.0

## 0.9.0

### Patch Changes

- Updated dependencies [[`996ce3f`](https://github.com/thomasfosterau/effect-rdf/commit/996ce3f86f78e2b1a83d673ddffd3b86d4be2653), [`4f2811a`](https://github.com/thomasfosterau/effect-rdf/commit/4f2811af047456ffab0f9f388d9e9836ac35eb83), [`45a651b`](https://github.com/thomasfosterau/effect-rdf/commit/45a651b00bf9195dfac251053c07263fcfc7d06f), [`21f053e`](https://github.com/thomasfosterau/effect-rdf/commit/21f053e0f7396d14daf9472668d47cf22801ee10), [`60a09e8`](https://github.com/thomasfosterau/effect-rdf/commit/60a09e87c8d57c271893286a849ae45a2ccb00ae), [`d2c8a82`](https://github.com/thomasfosterau/effect-rdf/commit/d2c8a8263bdcaa24a69b9d4a58dd01e0ecce044d), [`d192a37`](https://github.com/thomasfosterau/effect-rdf/commit/d192a372b74d3c69ef6477f75d712470d46b04d0), [`b4cc173`](https://github.com/thomasfosterau/effect-rdf/commit/b4cc17379a6fe351e3cb17d4307b6baa2fbbe880)]:
  - @thomasfosterau/effect-rdf@0.9.0

## 0.8.0

### Patch Changes

- [#315](https://github.com/thomasfosterau/effect-rdf/pull/315) [`8060e1b`](https://github.com/thomasfosterau/effect-rdf/commit/8060e1b633f560142617920bd8bd779e410f07fc) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Bundlers now drop the parts of the library an app doesn't use: `dist/` has one file per module, and the calls each makes while loading are marked pure.
- Updated dependencies [[`e041b87`](https://github.com/thomasfosterau/effect-rdf/commit/e041b87db03277030cdcbb4de03ee45c425f3067), [`8060e1b`](https://github.com/thomasfosterau/effect-rdf/commit/8060e1b633f560142617920bd8bd779e410f07fc)]:
  - @thomasfosterau/effect-rdf@0.8.0

## 0.7.5

### Patch Changes

- [#311](https://github.com/thomasfosterau/effect-rdf/pull/311) [`ed1d9d4`](https://github.com/thomasfosterau/effect-rdf/commit/ed1d9d48cd5e5b16ba9ea83e60b29b54e038f599) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Spell out the one-letter parameter names in the declarations and doc comments, so an editor shows what each argument is. Behaviour is unchanged.
- Updated dependencies [[`ed1d9d4`](https://github.com/thomasfosterau/effect-rdf/commit/ed1d9d48cd5e5b16ba9ea83e60b29b54e038f599)]:
  - @thomasfosterau/effect-rdf@0.7.5

## 0.7.4

### Patch Changes

- Updated dependencies []:
  - @thomasfosterau/effect-rdf@0.7.4

## 0.7.3

### Patch Changes

- Updated dependencies [[`dcb290e`](https://github.com/thomasfosterau/effect-rdf/commit/dcb290ee40d2983b026d70d7dc9a93bfe0d30e37)]:
  - @thomasfosterau/effect-rdf@0.7.3

## 0.7.2

### Patch Changes

- Updated dependencies [[`cc7d1b5`](https://github.com/thomasfosterau/effect-rdf/commit/cc7d1b5cb625a0c6356cf2f7cae7f57afc7686af)]:
  - @thomasfosterau/effect-rdf@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [[`5880f36`](https://github.com/thomasfosterau/effect-rdf/commit/5880f36ee4c23d3565b2b4cf4032a5c097a32f22)]:
  - @thomasfosterau/effect-rdf@0.7.1

## 0.7.0

### Minor Changes

- [#292](https://github.com/thomasfosterau/effect-rdf/pull/292) [`e18a340`](https://github.com/thomasfosterau/effect-rdf/commit/e18a340a5f964851bba6d2ab3abddd9f6d849be1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Options objects (`SparqlApiClient` options and per-call options, `SparqlApi.Paths`, `SparqlApiBuilder` options, `NodeSparqlServer` serve and memory options, `Cli.run`'s options) no longer accept an explicit `undefined` for an optional member: leave the key out ([#162](https://github.com/thomasfosterau/effect-rdf/issues/162)).

- [#279](https://github.com/thomasfosterau/effect-rdf/pull/279) [`7bc3204`](https://github.com/thomasfosterau/effect-rdf/commit/7bc3204a0f87380abc910a7f8cc73ded4de96aaa) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add the `@thomasfosterau/effect-rdf/rdfa` subpath: RDFa 1.1 in HTML (RDFa Core with the HTML+RDFa host language rules, RDFa Lite, property copying and the `role` attribute). It needs the optional `@thomasfosterau/effect-xml` peer.

- [#280](https://github.com/thomasfosterau/effect-rdf/pull/280) [`ec5dfbf`](https://github.com/thomasfosterau/effect-rdf/commit/ec5dfbfaec70f10c11d44aa90cc86d013c564285) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add the `@thomasfosterau/effect-rdf/structured` subpath: `Structured.extractAll` reads a page's RDFa and its embedded JSON-LD blocks into one dataset, from one parse of the HTML.

- [#281](https://github.com/thomasfosterau/effect-rdf/pull/281) [`b76187b`](https://github.com/thomasfosterau/effect-rdf/commit/b76187baeaba711417289f99101039ab0dcf1224) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Read HTML microdata: `Microdata.parse` in `@thomasfosterau/effect-rdf/structured` follows the W3C Microdata to RDF note (with `itemprop-reverse` and vocabulary registries), and `Structured.extractAll` now merges a page's microdata with its RDFa and JSON-LD.

### Patch Changes

- [#275](https://github.com/thomasfosterau/effect-rdf/pull/275) [`63594bd`](https://github.com/thomasfosterau/effect-rdf/commit/63594bdcef6b819ea9dcd5f52e37d55b1e42b3c6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - SPARQL TSV results now escape blank-node labels that are not valid `BLANK_NODE_LABEL`s, so they parse back; `Xsd.canonicalize` keeps every digit of an `xsd:double` instead of rounding it to single precision.

- [#277](https://github.com/thomasfosterau/effect-rdf/pull/277) [`00b7f5d`](https://github.com/thomasfosterau/effect-rdf/commit/00b7f5df7f8df5420f361b4de0cc56d3be4b29e6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Widen the optional `@thomasfosterau/effect-ext` peer to 0.2 through 0.8.

- [#276](https://github.com/thomasfosterau/effect-rdf/pull/276) [`b9e4881`](https://github.com/thomasfosterau/effect-rdf/commit/b9e4881ffdf10122494ec16bd116ea0f0d549c59) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The optional `@thomasfosterau/effect-xml` peer now accepts 0.3 through 0.6 as well as 0.2, so consumers on effect-parse 0.6 can use the RDF/XML, XMP and SPARQL XML paths with current effect-xml.

- [#291](https://github.com/thomasfosterau/effect-rdf/pull/291) [`683b113`](https://github.com/thomasfosterau/effect-rdf/commit/683b113c482b14de2b478d869d981e6c866e5701) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - SPARQL and N3 spell absent values as `Option` ([#162](https://github.com/thomasfosterau/effect-rdf/issues/162)):
  
  - `Protocol.parseContentType` returns `Option<ContentType>`; `Protocol.datasetFromParams` succeeds with `Option<DatasetSpec>`, and a decoded `Operation`'s `dataset` / `using` are `Option`s.
  - `ServerFormats.negotiateSerializer` returns `Option<Serializer>`.
  - `Options.Resolved`'s `graphStorePath`, `baseUrl`, `baseIri`, `queryTimeout`, `updateTimeout`, `maxResults` and `cors` are `Option`s.
  - `ServiceDescription.DescriptionOptions.updateEndpoint` is an `Option<string>`.
  - N3 `Model.Document.baseIri` is an `Option<string>`.
  - `QueryBuilder.values` takes rows whose missing keys are `UNDEF`; an explicit `undefined` value is no longer accepted. `QueryBuilder.Row`'s unbound variables are absent keys.
  - Options objects (`EngineOptions`, `RequestOptions`, `Parser.ParseOptions`, `Generator` options, server `Options`, `SparqlClient` options, `SqlStoreOptions`, `ToolOptions`, N3 and SHACL-SPARQL options) no longer accept an explicit `undefined` for an optional member: leave the key out.
  
  The SPARQL AST and algebra, and the evaluator's per-solution types (`Bindings`, `QuadPattern`, expression values), keep `undefined` for unbound slots.
- Updated dependencies [[`63594bd`](https://github.com/thomasfosterau/effect-rdf/commit/63594bdcef6b819ea9dcd5f52e37d55b1e42b3c6), [`2c6daf4`](https://github.com/thomasfosterau/effect-rdf/commit/2c6daf44fcb79c16697c772cbc09902f0ca66290), [`00b7f5d`](https://github.com/thomasfosterau/effect-rdf/commit/00b7f5df7f8df5420f361b4de0cc56d3be4b29e6), [`63427b5`](https://github.com/thomasfosterau/effect-rdf/commit/63427b5db5161eef4329fd46c5394073f8472aa1), [`b9e4881`](https://github.com/thomasfosterau/effect-rdf/commit/b9e4881ffdf10122494ec16bd116ea0f0d549c59), [`1342598`](https://github.com/thomasfosterau/effect-rdf/commit/1342598b3a160007f3a4781d9978094f0ba7a8ea), [`3e96dc1`](https://github.com/thomasfosterau/effect-rdf/commit/3e96dc154075960fe1750728456fb41b894eda22), [`3d9830f`](https://github.com/thomasfosterau/effect-rdf/commit/3d9830f5d05cc224bfb4b862a1cb906b10581ead), [`9b57ea5`](https://github.com/thomasfosterau/effect-rdf/commit/9b57ea5e504083824b690f3862fd2897866b04f4), [`795f69e`](https://github.com/thomasfosterau/effect-rdf/commit/795f69e5fcd573d33f05539a132d6bef0d95361e), [`87856f9`](https://github.com/thomasfosterau/effect-rdf/commit/87856f987b780156b55de98d131ea3fa4b54309a), [`683b113`](https://github.com/thomasfosterau/effect-rdf/commit/683b113c482b14de2b478d869d981e6c866e5701), [`5413ec9`](https://github.com/thomasfosterau/effect-rdf/commit/5413ec95a85fe0ff3fdbe7e355ef16de984b9351), [`7bc3204`](https://github.com/thomasfosterau/effect-rdf/commit/7bc3204a0f87380abc910a7f8cc73ded4de96aaa), [`fae75c6`](https://github.com/thomasfosterau/effect-rdf/commit/fae75c69a30cb8ac21c871c09e4d1470ace6473e), [`64d40e3`](https://github.com/thomasfosterau/effect-rdf/commit/64d40e3db39ebfe5db890ae38fea3be92273dbc0), [`dfb25cd`](https://github.com/thomasfosterau/effect-rdf/commit/dfb25cd54a4d8c068185706ef6945cff7b114423), [`ec5dfbf`](https://github.com/thomasfosterau/effect-rdf/commit/ec5dfbfaec70f10c11d44aa90cc86d013c564285), [`b76187b`](https://github.com/thomasfosterau/effect-rdf/commit/b76187baeaba711417289f99101039ab0dcf1224)]:
  - @thomasfosterau/effect-rdf@0.7.0

## 0.6.0

### Minor Changes

- [#266](https://github.com/thomasfosterau/effect-rdf/pull/266) [`2adc70d`](https://github.com/thomasfosterau/effect-rdf/commit/2adc70d23b960acd9fa999c07f953f7883e81ac7) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The `@thomasfosterau/effect-parse` peer range is now `^0.5.0 || ^0.6.0`, the lines the suites pass against. 0.6 was left out before; 0.4 is dropped because the grammars no longer load with it. Upgrade effect-parse to 0.5 or 0.6 if you are on 0.4.

- [#265](https://github.com/thomasfosterau/effect-rdf/pull/265) [`0bfed75`](https://github.com/thomasfosterau/effect-rdf/commit/0bfed75b225acccf88786302b236e2ce5f2f2a0f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The SPARQL server can gzip its responses. With `compress: true` (or `--compress` / `SPARQL_SERVER_COMPRESS` on the CLI), streamed and byte responses are gzipped, still streamed, for clients whose `Accept-Encoding` admits gzip, and every such response carries `Vary: Accept-Encoding`. It is off by default, for servers behind a proxy that compresses.

- [#258](https://github.com/thomasfosterau/effect-rdf/pull/258) [`3c682ec`](https://github.com/thomasfosterau/effect-rdf/commit/3c682ec171ead948f50220704fe437a984ff3e65) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The SPARQL server refuses cross-origin writes. An update or Graph Store write is answered `403` when its `Origin` is neither the server's own nor admitted by `cors.allowedOrigins`, or when the browser marks it `Sec-Fetch-Site: cross-site`, so a form on another site cannot change the store (CSRF). Requests without those headers and permissive CORS (`cors: true`) are unaffected. New: `Options.isCrossOriginWrite`.
  
  Breaking for `effect-sparql-server`: the command is now read-only unless given `--writable` (`SPARQL_SERVER_WRITABLE`), listens on `127.0.0.1` unless given `--host`, and bounds each query to 30 seconds and 100,000 results (`--timeout 0` and `--max-results 0` lift the limits). `--read-only` is still accepted and is the default; with `--writable` it is an error. `Cli.defaults` holds the defaults.

### Patch Changes

- Updated dependencies [[`58f1c6b`](https://github.com/thomasfosterau/effect-rdf/commit/58f1c6b2b135e5ef73be9aa7581efd785d62152d), [`792bec2`](https://github.com/thomasfosterau/effect-rdf/commit/792bec2dc3053e1d28688d7c280e00d72d65b22a), [`2adc70d`](https://github.com/thomasfosterau/effect-rdf/commit/2adc70d23b960acd9fa999c07f953f7883e81ac7), [`d1aa9ed`](https://github.com/thomasfosterau/effect-rdf/commit/d1aa9edff03769fc71cc64f80abb1cc87ee81304), [`98d4951`](https://github.com/thomasfosterau/effect-rdf/commit/98d49514f1943d0b051b57bdc6af235b4d7a690e), [`71763ac`](https://github.com/thomasfosterau/effect-rdf/commit/71763aca014dc0f73b953069e2a6dce4a2eee3d0), [`3556f4c`](https://github.com/thomasfosterau/effect-rdf/commit/3556f4ce4a95fa86fa75a85c117d0fd5a3920807), [`420f9f4`](https://github.com/thomasfosterau/effect-rdf/commit/420f9f4544640d9f254b5ba1168d1f6f647676a6), [`0bfed75`](https://github.com/thomasfosterau/effect-rdf/commit/0bfed75b225acccf88786302b236e2ce5f2f2a0f), [`3c682ec`](https://github.com/thomasfosterau/effect-rdf/commit/3c682ec171ead948f50220704fe437a984ff3e65), [`37274b0`](https://github.com/thomasfosterau/effect-rdf/commit/37274b034aa475da192f4164352d6ca06c2e55ed)]:
  - @thomasfosterau/effect-rdf@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [[`cfb702f`](https://github.com/thomasfosterau/effect-rdf/commit/cfb702f2e6d12117a25103812e29fd0896b6a1e0)]:
  - @thomasfosterau/effect-rdf@0.5.0

## 0.4.0

### Minor Changes

- [#187](https://github.com/thomasfosterau/effect-rdf/pull/187) [`56e31e1`](https://github.com/thomasfosterau/effect-rdf/commit/56e31e13d4fb1360a22e592c4485ba739f90cebb) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The optional `@thomasfosterau/effect-xml` peer is now `^0.2.0` (was `^0.1.0`): the RDF/XML reader reads effect-xml 0.2's `Option`-valued SAX events and error positions. **Breaking** for apps that install effect-xml 0.1: upgrade it to 0.2.

### Patch Changes

- Updated dependencies [[`26af0c3`](https://github.com/thomasfosterau/effect-rdf/commit/26af0c34df26807e2dc62cbbf7ad99dd2daaf435), [`56e31e1`](https://github.com/thomasfosterau/effect-rdf/commit/56e31e13d4fb1360a22e592c4485ba739f90cebb)]:
  - @thomasfosterau/effect-rdf@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies [[`82ed1b1`](https://github.com/thomasfosterau/effect-rdf/commit/82ed1b1566950f4deb12d87286ada5a44656cca1)]:
  - @thomasfosterau/effect-rdf@0.3.1

## 0.3.0

### Minor Changes

- [#161](https://github.com/thomasfosterau/effect-rdf/pull/161) [`16f3f83`](https://github.com/thomasfosterau/effect-rdf/commit/16f3f836376941d86d5bcfcbe5eefb97d7d49878) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Tagged error classes are now nominally branded (`Schema.TaggedError<Self, { readonly brand: unique symbol }>`): a structurally identical object is no longer assignable to an error class type such as `RdfParseError`, `ShExError` or `SparqlError`.
  
  Integer-valued error fields now use `Schema.Int` and reject `NaN`, `Infinity` and fractional values when decoded or constructed: `line` and `column` of `RdfParseError`, `XmlParseError` (`offset` too), `SparqlParseError` and `ResultsParseError`, and `status` of `HttpStatusError` and `ProtocolError`. ShEx JSON `mininclusive`, `minexclusive`, `maxinclusive` and `maxexclusive`, and the `TermCodec.integer` codec's schema, now use `Schema.Finite` and reject `NaN` and the infinities. `TermCodec.number`, `TermCodec.value` and the `xsd:double` / `xsd:float` codec keep `Schema.Number` because `NaN` and `INF` are valid XSD values.

### Patch Changes

- [#150](https://github.com/thomasfosterau/effect-rdf/pull/150) [`c83f38b`](https://github.com/thomasfosterau/effect-rdf/commit/c83f38bfa2dde8fd3c8015c58a516290badf8ae2) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Widen the `@thomasfosterau/effect-parse` peer to `^0.4.0 || ^0.5.0` (was `^0.4.0`, which on 0.x refuses 0.5). The grammars run unchanged on both lines: every unit and conformance test passes against effect-parse 0.4.1 and 0.5.0. A consumer already on effect-parse 0.5 (effect-bib, effect-document) no longer gets an unmet peer or a second copy with its own `Parser` / `Token` identities. `@thomasfosterau/effect-xml` 0.1.0 still declares effect-parse `^0.4.1` itself; its next release widens the same way.
- Updated dependencies [[`9c1bbaf`](https://github.com/thomasfosterau/effect-rdf/commit/9c1bbaf7d5a8cfa9cca36401b843b830d00799c8), [`296f14f`](https://github.com/thomasfosterau/effect-rdf/commit/296f14fe7ac20377eca93fe4abe902a144e8aed7), [`4564569`](https://github.com/thomasfosterau/effect-rdf/commit/4564569c96f986a43f5acbd41b91f04dd3b42efe), [`16f3f83`](https://github.com/thomasfosterau/effect-rdf/commit/16f3f836376941d86d5bcfcbe5eefb97d7d49878), [`3191f0f`](https://github.com/thomasfosterau/effect-rdf/commit/3191f0fe9a30ad44bb171454456f3e706cd578d3), [`2724268`](https://github.com/thomasfosterau/effect-rdf/commit/2724268f6217642252323a75d65aa0a68e44c835), [`c83f38b`](https://github.com/thomasfosterau/effect-rdf/commit/c83f38bfa2dde8fd3c8015c58a516290badf8ae2)]:
  - @thomasfosterau/effect-rdf@0.3.0

## 0.2.0

### Minor Changes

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
- Updated dependencies [[`c401d0f`](https://github.com/thomasfosterau/effect-rdf/commit/c401d0f8cac5b1aa65a13442c879961668f8d535), [`8fd49a8`](https://github.com/thomasfosterau/effect-rdf/commit/8fd49a85f35415a0678f5e323e73f0452a2a1f5e), [`f0de8a5`](https://github.com/thomasfosterau/effect-rdf/commit/f0de8a5a2b92dd211429f425df996a3b10188205), [`662413d`](https://github.com/thomasfosterau/effect-rdf/commit/662413dc47f28960ac21433dd9b4605dc4ca9157), [`d7935a7`](https://github.com/thomasfosterau/effect-rdf/commit/d7935a74b830c3f060c70bbe1089467abfbf70c7)]:
  - @thomasfosterau/effect-rdf@0.2.0

## 0.1.0

### Minor Changes

- [#82](https://github.com/thomasfosterau/effect-rdf/pull/82) [`2ab97ef`](https://github.com/thomasfosterau/effect-rdf/commit/2ab97efe72297eab968a16f17acad90c3e941ab8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The CLI is built with `effect/cli`: generated `--help`, `--version` and shell completions, typed flags, and every flag backed by a `SPARQL_SERVER_*` environment variable through `Config` (a flag wins over the environment, which wins over the default). The flag names and their behaviour are unchanged; `--base-url` must now be an absolute IRI. New exports: `Cli.command`, `Cli.config`, `Cli.Flags`, `Cli.toArguments` and `Cli.envPrefix`; `Cli.run` takes an optional `{ version }`.

- [#94](https://github.com/thomasfosterau/effect-rdf/pull/94) [`8b26c37`](https://github.com/thomasfosterau/effect-rdf/commit/8b26c37aba87fc900ab11bb4680f98c33b64d48d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Describe the SPARQL 1.1 Protocol and Graph Store HTTP Protocol as an Effect `effect/http-api` definition ([#60](https://github.com/thomasfosterau/effect-rdf/issues/60)).

  - Server: `SparqlApi` is the `HttpApi` (groups `sparql` and `graphStore`) with every request and response media type, the protocol's error statuses and `openApi` for its OpenAPI document; `SparqlApiBuilder.layerRoutes` serves it with `HttpApiBuilder`, delegating to the existing protocol code so behaviour is identical (the conformance suites run against both servers), with fallback routes for `405`, CORS preflights and direct graph identification; `SparqlApiBuilder.makeTestClient` is an in-process client for those routes.
  - Client: `SparqlApiClient` is a client derived from `SparqlApi` with `HttpApiClient`, with helpers that parse results and graphs (`results`, `construct`, `update`, `readGraph`, `writeGraph`), alongside the hand-written `SparqlClient`.

  `effect/http-api` is `@stability unstable` in Effect 4.

- [#125](https://github.com/thomasfosterau/effect-rdf/pull/125) [`2dba0a9`](https://github.com/thomasfosterau/effect-rdf/commit/2dba0a9acb4894c9050321d738b69e9e99d71e89) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - New package: the Node side of `@thomasfosterau/effect-rdf/sparql`. `NodeSparqlServer.layer` / `layerMemory` serve effect-rdf's platform-neutral `SparqlServer` on a `node:http` socket (through `@effect/platform-node`); `Cli` and the `effect-sparql-server` executable serve RDF files from the command line; `SparqlApi` describes the SPARQL 1.1 Protocol and Graph Store HTTP Protocol as an Effect `HttpApi` (with its OpenAPI document), served by `SparqlApiBuilder` (`makeTestClient` is an in-process client for its routes) and with the derived `SparqlApiClient`. Peers: `effect` `^4.1.2` (its `@effect/platform-node` 4.1.2 dependency requires it, and `SparqlApi` uses 4.1's list of content types per response stream) and `@thomasfosterau/effect-parse` `^0.4.0`. Service keys: `@thomasfosterau/effect-sparql-node/SparqlApiClient` and `…/SparqlApi/SchemaFallback`.

### Patch Changes

- Updated dependencies [[`3a8ae1c`](https://github.com/thomasfosterau/effect-rdf/commit/3a8ae1c165f0716a719057404bb578bca9df537c), [`e7420ff`](https://github.com/thomasfosterau/effect-rdf/commit/e7420ffd0993847ba4733d210d62b4b6b83c8273), [`8985f20`](https://github.com/thomasfosterau/effect-rdf/commit/8985f20a395f78a2e35aa62abaae78e109e748cf), [`dcafad2`](https://github.com/thomasfosterau/effect-rdf/commit/dcafad279bbdb6b7d4a5b342b60305c6c5d9198c), [`fad7ee6`](https://github.com/thomasfosterau/effect-rdf/commit/fad7ee62638f6c4748c8a58dc1ccbc678c9eeefb), [`85ddfa9`](https://github.com/thomasfosterau/effect-rdf/commit/85ddfa9fbad286e8bda116c2fe4b1bd9c4749651), [`3cb843f`](https://github.com/thomasfosterau/effect-rdf/commit/3cb843f9f71f82ce31f6e9f6c0c51951a0fd165b), [`424de4a`](https://github.com/thomasfosterau/effect-rdf/commit/424de4ad243935f505db4d3e63c5a8a70a3566ff), [`c94fd3a`](https://github.com/thomasfosterau/effect-rdf/commit/c94fd3a78fef89e14be47599d251320c746e0798), [`f8f7598`](https://github.com/thomasfosterau/effect-rdf/commit/f8f7598d85ea8e7069c6a87a9b14a4a4ab6ff75a), [`eef91e7`](https://github.com/thomasfosterau/effect-rdf/commit/eef91e7187c1c1ca902d2803cc350632c447f4af), [`c94fd3a`](https://github.com/thomasfosterau/effect-rdf/commit/c94fd3a78fef89e14be47599d251320c746e0798), [`b4d704c`](https://github.com/thomasfosterau/effect-rdf/commit/b4d704cd8d4b48d8a47413e90cef46366ff6b1cf), [`be13daa`](https://github.com/thomasfosterau/effect-rdf/commit/be13daab784cd10dbb4de659afe1ee8ee8aa1db9), [`7fc6de8`](https://github.com/thomasfosterau/effect-rdf/commit/7fc6de832606e5765c196f1495e0607f23af0f7e), [`63d2cc7`](https://github.com/thomasfosterau/effect-rdf/commit/63d2cc71d95efff2e84f691721a26db0e1fa1084), [`47ee66a`](https://github.com/thomasfosterau/effect-rdf/commit/47ee66a187a71d429c213f50c2bcaf92a5463e9e), [`bb36247`](https://github.com/thomasfosterau/effect-rdf/commit/bb362471c7ee385626cca4d6da598507e6dca614), [`23158ee`](https://github.com/thomasfosterau/effect-rdf/commit/23158eebc03de4084c627050d747f15fb123f83c), [`d678809`](https://github.com/thomasfosterau/effect-rdf/commit/d6788095c940d69ad390168abe52b6c8fa361c3a), [`3c78ccb`](https://github.com/thomasfosterau/effect-rdf/commit/3c78ccbe0753fd404a7ddd098b6afb0e1fe72f4e), [`0e3a46e`](https://github.com/thomasfosterau/effect-rdf/commit/0e3a46e1c018a083bbf118511e75111cba6e03b2), [`6decea0`](https://github.com/thomasfosterau/effect-rdf/commit/6decea0719eabb3f73754399b8f00e5fc9be3290), [`7d5c493`](https://github.com/thomasfosterau/effect-rdf/commit/7d5c4932543805c813ec0711963d4b7476072b9e), [`6baf773`](https://github.com/thomasfosterau/effect-rdf/commit/6baf773d3a75decba5b771e8854f66997261c6a8), [`6c2d920`](https://github.com/thomasfosterau/effect-rdf/commit/6c2d920531b9963a5dc558b88f2d3984a69849c3), [`ea22360`](https://github.com/thomasfosterau/effect-rdf/commit/ea2236084cc473130a73ecf9bbcea34e207be0d3), [`2dba0a9`](https://github.com/thomasfosterau/effect-rdf/commit/2dba0a9acb4894c9050321d738b69e9e99d71e89), [`b221240`](https://github.com/thomasfosterau/effect-rdf/commit/b2212401f83c950391cab1f92bf36419599e4ee8), [`82a22d7`](https://github.com/thomasfosterau/effect-rdf/commit/82a22d70e823a80ae29c50c64c32fb0e223b4963), [`0c210bb`](https://github.com/thomasfosterau/effect-rdf/commit/0c210bb321ee0c667559fa6b66c0500f419b6f55), [`56991c7`](https://github.com/thomasfosterau/effect-rdf/commit/56991c75c91de769946f56f6674b9fa93ea08983), [`43e8070`](https://github.com/thomasfosterau/effect-rdf/commit/43e8070cabe72340d424789cf97cbc53a5598078), [`7535550`](https://github.com/thomasfosterau/effect-rdf/commit/75355509761064f0a612e8380c0fabcd568e5e29), [`dcafad2`](https://github.com/thomasfosterau/effect-rdf/commit/dcafad279bbdb6b7d4a5b342b60305c6c5d9198c), [`80ff70d`](https://github.com/thomasfosterau/effect-rdf/commit/80ff70dff12cad0cc904fd5527f56efe585a7643), [`938253e`](https://github.com/thomasfosterau/effect-rdf/commit/938253e932bdc97c2deb23619dbc5c519b1d3e26), [`e7420ff`](https://github.com/thomasfosterau/effect-rdf/commit/e7420ffd0993847ba4733d210d62b4b6b83c8273), [`55b85c0`](https://github.com/thomasfosterau/effect-rdf/commit/55b85c07182646043f3b84f581ead928cab98d54), [`6337464`](https://github.com/thomasfosterau/effect-rdf/commit/63374649a8547e82755c2cbb3d02699fc4b91a5f), [`6d7544a`](https://github.com/thomasfosterau/effect-rdf/commit/6d7544a11e3e4b7347ba206a3a7f980321da6f03), [`a282f22`](https://github.com/thomasfosterau/effect-rdf/commit/a282f22528c4616e82cd51ff004ecc32af330cf6), [`cab9945`](https://github.com/thomasfosterau/effect-rdf/commit/cab9945e62857000f608ee563b0770ee59e49ff1), [`767bcd8`](https://github.com/thomasfosterau/effect-rdf/commit/767bcd84e956ce0fea4888208dd9c39c88412968), [`5eb0e1e`](https://github.com/thomasfosterau/effect-rdf/commit/5eb0e1eb789862af0e85a46332aacec4cdec07aa), [`08f6ccd`](https://github.com/thomasfosterau/effect-rdf/commit/08f6ccd012b4f6ac67335d0e2df71025e0fccc7a), [`8072121`](https://github.com/thomasfosterau/effect-rdf/commit/8072121863c993b4a866efb2db91882ffbfda148), [`5bcfc83`](https://github.com/thomasfosterau/effect-rdf/commit/5bcfc83732618ddc2914eaa798b5cbbbe8a777c1), [`bd7b393`](https://github.com/thomasfosterau/effect-rdf/commit/bd7b393cbcc2cf8e7d0936206d164469d12928e5)]:
  - @thomasfosterau/effect-rdf@0.1.0

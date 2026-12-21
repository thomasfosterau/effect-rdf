---
'@thomasfosterau/effect-rdf': minor
'@thomasfosterau/effect-sparql-node': patch
---

SPARQL and N3 spell absent values as `Option` (#162):

- `Protocol.parseContentType` returns `Option<ContentType>`; `Protocol.datasetFromParams` succeeds with `Option<DatasetSpec>`, and a decoded `Operation`'s `dataset` / `using` are `Option`s.
- `ServerFormats.negotiateSerializer` returns `Option<Serializer>`.
- `Options.Resolved`'s `graphStorePath`, `baseUrl`, `baseIri`, `queryTimeout`, `updateTimeout`, `maxResults` and `cors` are `Option`s.
- `ServiceDescription.DescriptionOptions.updateEndpoint` is an `Option<string>`.
- N3 `Model.Document.baseIri` is an `Option<string>`.
- `QueryBuilder.values` takes rows whose missing keys are `UNDEF`; an explicit `undefined` value is no longer accepted. `QueryBuilder.Row`'s unbound variables are absent keys.
- Options objects (`EngineOptions`, `RequestOptions`, `Parser.ParseOptions`, `Generator` options, server `Options`, `SparqlClient` options, `SqlStoreOptions`, `ToolOptions`, N3 and SHACL-SPARQL options) no longer accept an explicit `undefined` for an optional member: leave the key out.

The SPARQL AST and algebra, and the evaluator's per-solution types (`Bindings`, `QuadPattern`, expression values), keep `undefined` for unbound slots.

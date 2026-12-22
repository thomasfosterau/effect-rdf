---
'@thomasfosterau/effect-rdf': minor
---

sparql: `Generator.GenerateError` is a `Schema.TaggedError` (`_tag: 'GenerateError'`, built with `new GenerateError({ message })`), with an `isGenerateError` guard. The generator's functions still throw it. `SparqlClient` operations given an AST that holds a term SPARQL cannot write (an invalid variable name, a malformed language tag) now fail with it as a typed error, and send nothing; before, the throw escaped the call or became a defect. `GenerateError` joins the `SparqlClientError` union, and a `SERVICE` pattern that cannot be written fails its evaluation with an `EvaluationError` instead of a defect.

Migration: code that constructs `GenerateError` passes `{ message }`; an exhaustive match over `SparqlClientError` needs a `GenerateError` case.

---
'@thomasfosterau/effect-rdf': minor
---

SHACL and ShEx model absence with `Option` (breaking):

- `Message.format` and `Message.substitute` take a lookup returning `Option<Term>`.
- `SemAct.SemActContext.node` is an `Option<Term>`, and a `SemAct.make` handler receives the action's code as an `Option<string>`.
- `ShExC.ParseResult.baseIri` is an `Option<string>`.
- The options objects (SHACL `Validator` options and `failOn`, `ValidationReport.makeResult` fields and `ToDatasetOptions`, `Sparql.Violation`, the SHACL-SPARQL `EvaluatorOptions` and `CompileOptions`, `ShExC` parse and print options, `ShapeMap.ParseOptions`, ShEx `Validator.Options`, `SemActContext.triple` / `triples`) no longer accept an explicit `undefined`; leave the key out.

---
'@thomasfosterau/effect-rdf': minor
---

Writers no longer let a term inject statements or query text. N-Triples, N-Quads, Turtle and TriG fail with `RdfSerializeError` on a literal whose language tag is not an RDF `LANGTAG` or whose direction is not `ltr`/`rtl`. `Generator` throws the new `Generator.GenerateError` for such a literal or for a variable name that is not a SPARQL `VARNAME`, and encodes blank-node labels that are not valid SPARQL labels. RDF/XML and the SPARQL XML and JSON results readers reject a malformed `xml:lang` (and JSON results an `its:dir` other than `ltr`/`rtl`). New: `LanguageTag.isLangTag`, `Lexical.isWritableLanguage`, `Lexical.isVarName`.

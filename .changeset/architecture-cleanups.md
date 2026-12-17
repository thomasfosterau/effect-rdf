---
'@thomasfosterau/effect-rdf': minor
---

Small fixes from the architecture audit:

- The format registry (`Formats`, `parserFor`, `serializerFor`, `toSchema`, the SPARQL `codecs`) holds `Parser` and `Serializer` rather than `Parser<any>` / `Serializer<any>`. `Parser` and `Serializer` declare their members with method syntax, so a parser with narrower options is still a `Parser`, and options a format doesn't take no longer type-check.
- XSD lexical checks follow XSD 1.1: `base64Binary` rejects a space after the last character, `token` treats only space, tab, CR and LF as whitespace, and `Name`, `NCName` and `NMTOKEN` use XML's exact name characters, astral ones included.
- `Iri.relativize` falls back to an absolute-path reference when the same-directory one would not round-trip.
- N3 values hash once even when their hash is 0, and the ShExC printer escapes IRIs and strings with `Term.escapeIri` and `Term.escapeString`.

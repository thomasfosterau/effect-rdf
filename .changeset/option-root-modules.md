---
'@thomasfosterau/effect-rdf': minor
---

Absent values in the data model, N-Triples, Turtle and RDF/JSON modules are now `Option`s instead of `undefined` (#162, part 1). Migrate as follows:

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

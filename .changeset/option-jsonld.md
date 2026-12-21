---
'@thomasfosterau/effect-rdf': minor
---

JSON-LD models absence with `Option` (breaking):

- `JsonLd.Options.base` is an `Option<string>`: leave it out to use the document URL, pass `Option.none()` for no base IRI (was `null`), or `Option.some(iri)`.
- `rdfDirection` no longer accepts `null`; leave it out instead.
- The options objects (`Options`, `ToRdfOptions`, `FromRdfOptions`, `FrameOptions`, `SerializeOptions`) and the loader models (`DocumentLoader.RemoteDocument`, `LoadOptions`, `Response`) no longer accept an explicit `undefined` for an optional member; leave the key out.
- `JsonLd.parse` reports the `base` option (or `baseIri`) as the result's `baseIri`.

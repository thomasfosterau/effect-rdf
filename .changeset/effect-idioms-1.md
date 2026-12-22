---
'@thomasfosterau/effect-rdf': minor
---

`DocumentLoader.makeCached` caches a JSON-LD loader on Effect's `Cache`: concurrent loads of one document share a fetch, failures are not kept, and `timeToLive` (or `layerHttpWith`'s new `cacheTimeToLive`) expires entries. `DocumentLoader.cached` is deprecated in its favour. `SparqlClient` headers accept `Redacted` values, revealed only when the request is sent. XMP's compressed-packet reader caps its output through `Stream`.

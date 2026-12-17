---
'@thomasfosterau/effect-rdf': minor
---

`DocumentLoader.layerHttp` now refuses non-HTTP schemes, `localhost` and loopback, private and link-local addresses, times out after 10 seconds, refuses documents over 1 MiB and keeps at most 100 documents in its cache. `layerHttpWith` and `makeHttpWith` take an `HttpOptions` to change those limits, `refusal(url)` explains a refusal, and `cached` takes a `capacity`. HTML script extraction is now linear in the page size.

---
'@thomasfosterau/effect-rdf': patch
---

`JsonLd`: the `<base>` element of an HTML document is resolved against the `base` option instead of being replaced by it. `DocumentLoader.RemoteDocument` has a new optional `htmlBase` that carries the element's `href`.

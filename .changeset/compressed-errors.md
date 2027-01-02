---
'@thomasfosterau/effect-rdf': patch
---

`SparqlServer`: with `compress` on, a gzipped error message no longer carries the `Content-Length` of the uncompressed text, which made clients such as `fetch` fail instead of reading the message.

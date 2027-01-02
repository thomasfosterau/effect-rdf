---
'@thomasfosterau/effect-rdf': patch
---

Reject incomplete or mixed SPARQL JSON results instead of treating a missing body as an empty SELECT. Empty `bindings` arrays and `false` ASK answers remain valid. ASK now waits for the response stream to finish. Both streaming and collected SELECT operations reject Boolean responses.

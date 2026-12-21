---
'@thomasfosterau/effect-rdf': patch
'@thomasfosterau/effect-sparql-node': patch
---

SPARQL TSV results now escape blank-node labels that are not valid `BLANK_NODE_LABEL`s, so they parse back; `Xsd.canonicalize` keeps every digit of an `xsd:double` instead of rounding it to single precision.

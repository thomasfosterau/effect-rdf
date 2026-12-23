---
'@thomasfosterau/effect-rdf': patch
---

The SPARQL, ShExC and Notation3 parsers take time proportional to the input on words joined by dots or hyphens (`SELECT.SELECT.…`), unclosed `/*` comments and a name quantified many times. These took quadratic time, so a few tens of kilobytes could block for seconds.

---
'@thomasfosterau/effect-rdf': minor
---

Parsers take their blank node label prefixes from `Serialization.BlankNodePrefixes`, a `Context.Reference` whose default is the process-wide counter used before. Provide `Serialization.makeBlankNodePrefixes()` for labels that don't depend on what ran earlier in the process; `Serialization.blankNodePrefix(options)` reads it. An explicit `blankNodePrefix` option still wins. CSVW table groups now load up to four tables at a time.

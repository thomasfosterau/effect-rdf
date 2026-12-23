---
'@thomasfosterau/effect-rdf': patch
---

Fix four parser bugs found by fuzzing:

- RDF/XML and XMP documents with many comments or processing instructions before a broken root element take linear time. A few hundred bytes could take minutes.
- SPARQL reports a prefix named like an `Object.prototype` member (`toString:`, `constructor:`) as undefined unless the query declares it.
- RDFa leaves a name with such an undeclared prefix (`constructor:a`) as an absolute IRI.
- Microdata replaces a lone surrogate in a property name with U+FFFD instead of dying.

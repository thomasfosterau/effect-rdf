---
'@thomasfosterau/effect-rdf': minor
---

Add `/rif`, a rule engine for RIF Core: `RifXml` reads rules in the XML syntax, `Combination` puts them together with what they import and with RDF graphs, and `Reasoner` works out what follows, with every built-in of RIF Datatypes and Built-Ins.

Add `/sparql/rif`: `RifStore` wraps a `QuadStore` so that SPARQL queries are answered under RIF Core entailment.

`xsd:decimal` results with 16 digits or more are no longer written with an exponent, which the datatype doesn't allow: `1/3` is `0.333333333333333333`. `Xsd.canonicalize` had the same mistake.

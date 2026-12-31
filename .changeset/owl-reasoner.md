---
'@thomasfosterau/effect-rdf': minor
---

Add `/owl`, an OWL 2 DL reasoner: `Ontology.fromDataset` reads an ontology from RDF, and `Reasoner` decides consistency, satisfiability and entailment, and finds instances, types, super- and subclasses, property values and equal individuals.

Add `/sparql/owl`: `OwlStore` wraps a `QuadStore` so that SPARQL queries are answered under OWL 2 Direct Semantics entailment. It uses `basicGraphPattern`, a new optional member of `QuadStoreShape` that answers a whole basic graph pattern.

`Vocab.owl` has the rest of the OWL 2 vocabulary.

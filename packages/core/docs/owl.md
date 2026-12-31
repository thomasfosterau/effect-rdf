# OWL (`@thomasfosterau/effect-rdf/owl`)

A reasoner for [OWL 2 DL](https://www.w3.org/TR/owl2-overview/) under the [Direct Semantics](https://www.w3.org/TR/owl2-direct-semantics/): it reads an ontology from RDF and decides what follows from it. `/sparql/owl` answers SPARQL queries with the same reasoner.

`Rdfs.closure` and `Entailment` (in the [data model](data-model.md#entailment)) are lighter and enough for subclasses, subproperties, domains and ranges. Use this subpath when classes are defined by expressions, or when you need disjointness, cardinality, inverse properties, property chains or keys.

## Reasoning

```ts
import * as Effect from 'effect/Effect';
import { Term } from '@thomasfosterau/effect-rdf';
import { Ontology, Reasoner } from '@thomasfosterau/effect-rdf/owl';
import { Axiom } from '@thomasfosterau/effect-rdf/owl/Axiom';
import { ClassExpression } from '@thomasfosterau/effect-rdf/owl/ClassExpression';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';

const family = `
  PREFIX : <http://example.org/>
  PREFIX owl: <http://www.w3.org/2002/07/owl#>
  PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
  :hasChild a owl:ObjectProperty ; owl:inverseOf :hasParent ; rdfs:range :Person .
  :Parent owl:equivalentClass [ owl:onProperty :hasChild ; owl:someValuesFrom :Person ] .
  :bob :hasParent :ann .`;

const iri = (name: string) => Term.namedNode(`http://example.org/${name}`);

const reason = Effect.fn('reason')(function* (turtle: string) {
  const { dataset } = yield* Turtle.parse(turtle);
  const reasoner = yield* Reasoner.make(yield* Ontology.fromDataset(dataset));
  const parent = ClassExpression.Class({ iri: iri('Parent') });

  return {
    consistent: yield* reasoner.isConsistent, // true for `family`
    parents: yield* reasoner.instances(parent), // [:ann]
    entailed: yield* reasoner.entails(
      Axiom.ClassAssertion({ type: parent, individual: iri('ann') }),
    ), // true
  };
});
```

| Module            | What it is                                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `Axiom`           | The axioms of OWL 2, a tagged union                                                                                                             |
| `ClassExpression` | Class expressions                                                                                                                               |
| `DataRange`       | Data ranges                                                                                                                                     |
| `Ontology`        | A set of axioms: `make` from axioms, `fromDataset` from RDF, `signature` for the names it uses                                                  |
| `Reasoner`        | `isConsistent`, `isSatisfiable`, `entails`, `instances`, `types`, `superClasses`, `subClasses`, `objectValues`, `dataValues`, `sameIndividuals` |

- **Reading.** `Ontology.fromDataset` reads the default graph by the [mapping from RDF](https://www.w3.org/TR/owl2-mapping-to-rdf/), and works out what most undeclared names are from how they are used. It fails with an `OntologyError` when the graph uses the OWL vocabulary in a way that has no reading. `owl:imports` is not followed: merge the imported graphs first.
- **Limits of OWL 2 DL.** A question that needs what OWL 2 DL forbids, such as a cardinality on a transitive property, fails with an `OntologyError`.
- **Open world.** What isn't entailed isn't false: an individual without a stated child may have one. Two names may also mean one individual, unless `owl:differentFrom` or `owl:AllDifferent` says not.
- **Inconsistency.** An inconsistent ontology entails everything, so check `isConsistent` first.
- **Cost.** The worst case grows faster than any exponential. A question that takes over `maxSteps` steps (5,000,000 by default) fails with a `ReasonerError` rather than give a wrong answer. Everything is in memory, and a disjunction that leaves an individual's class open costs a check of that individual: expect to reason over thousands of individuals, not millions.

## Queries (`@thomasfosterau/effect-rdf/sparql/owl`)

`OwlStore` wraps a [store](sparql.md#storage-backends-storequadstore) so that queries are answered with what its graphs entail, by the [OWL 2 Direct Semantics entailment regime](https://www.w3.org/TR/sparql11-entailment/#OWL2DirectSemEntRegime).

```ts
import { Engine, Results, Store } from '@thomasfosterau/effect-rdf/sparql';
import { OwlStore } from '@thomasfosterau/effect-rdf/sparql/owl';

const query = Effect.fn('query')(function* (turtle: string) {
  const { dataset } = yield* Turtle.parse(turtle);
  const store = yield* OwlStore.make(yield* Store.makeMemory(dataset));
  const parents = yield* Engine.make(store).select(`
    PREFIX : <http://example.org/>
    SELECT ?x { ?x a :Parent }
  `);

  return yield* Results.collect(parents); // ?x is :ann
});
```

`OwlStore.layer()` does the same to the `QuadStore` in the context.

- Each graph that a pattern is matched against is an ontology of its own; the graphs of a merged default graph are one ontology. A query fails if the ontology is inconsistent.
- Variables stand for names, anonymous individuals and literals in the ontology. A class variable stands for a named class, never for a class expression.
- A blank node in a query has to be one of the ontology's individuals: that some individual must exist is not enough. Ask for that with a class expression: `?x a [ owl:onProperty :hasChild ; owl:someValuesFrom owl:Thing ]`.
- A variable predicate finds what is entailed of individuals. Of classes and properties it finds only what is stated, so write `rdfs:subClassOf` out to get what is entailed.
- Annotations, and patterns that can't be read as axioms, match as stated.
- Update through the wrapped store: `OwlStore` keeps its reasoners until a change is made through it.

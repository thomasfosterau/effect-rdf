# RIF (`@thomasfosterau/effect-rdf/rif`)

A reasoner for [RIF Core](https://www.w3.org/TR/rif-core/), the W3C's rule language: it reads rules in the XML syntax and works out what follows from them and from the RDF graphs they are used with. `/sparql/rif` answers SPARQL queries with the same reasoner.

Use `Rdfs.closure` or [`/owl`](owl.md) for what an ontology says by itself, and [`/n3`](n3.md) for rules in Notation3.

## Reasoning

```ts
import * as Effect from 'effect/Effect';
import { Combination, Reasoner, RifXml } from '@thomasfosterau/effect-rdf/rif';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';

// ?x :uncle ?z if ?x :parent ?y and ?y :brother ?z
const rules = `<!DOCTYPE Document [<!ENTITY ex "http://example.org/">
  <!ENTITY rif "http://www.w3.org/2007/rif#">]>
<Document xmlns="&rif;"><payload><Group><sentence>
  <Forall>
    <declare><Var>x</Var></declare><declare><Var>y</Var></declare><declare><Var>z</Var></declare>
    <formula><Implies>
      <if><And>
        <formula><Frame><object><Var>x</Var></object>
          <slot ordered="yes"><Const type="&rif;iri">&ex;parent</Const><Var>y</Var></slot>
        </Frame></formula>
        <formula><Frame><object><Var>y</Var></object>
          <slot ordered="yes"><Const type="&rif;iri">&ex;brother</Const><Var>z</Var></slot>
        </Frame></formula>
      </And></if>
      <then><Frame><object><Var>x</Var></object>
        <slot ordered="yes"><Const type="&rif;iri">&ex;uncle</Const><Var>z</Var></slot>
      </Frame></then>
    </Implies></formula>
  </Forall>
</sentence></Group></payload></Document>`;

const family = `PREFIX : <http://example.org/>
  :ann :parent :bob . :bob :brother :cat .`;

const reason = Effect.fn('reason')(function* (rif: string, turtle: string) {
  const document = yield* RifXml.parse(rif);
  const { dataset } = yield* Turtle.parse(turtle);
  const combination = yield* Combination.make(
    [document],
    [{ dataset, profile: Combination.profiles.Simple }],
  );
  const reasoner = yield* Reasoner.make(combination);

  return reasoner.inferred; // :ann :uncle :cat .
});
```

| Module        | What it is                                                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `Document`    | Rules, and the formulas and expressions they are made of: tagged unions, to build rules in code                                              |
| `RifXml`      | `parse` reads a document, `parseFormula` a condition to ask about                                                                            |
| `Combination` | Documents with the graphs they are used with: `make`, or `load` to follow imports too                                                        |
| `Loader`      | The service that reads what is imported. `make` and `layer` have only what you give it; none reads the network                               |
| `Reasoner`    | `make` works everything out, and gives `inferred`, `entails` and `solutions`; `Reasoner.entails` asks one question, and stops when it is met |

- **Rules.** All of RIF Core: frames, memberships, predicates, equality and disjunction in conditions, lists, and every function and predicate of [Datatypes and Built-Ins](https://www.w3.org/TR/rif-dtb/). Equality in a conclusion, subclass formulas, and functions that are not built in are of the larger dialects, and fail to parse. The presentation syntax is not read.
- **Safety.** A rule must give each of its variables a value from a fact, or from a built-in it can compute. `Reasoner.make` fails with a `RifError` otherwise.
- **Built-ins.** RIF leaves open what a built-in does with arguments it isn't meant for. Here the condition it is in doesn't hold.
- **Graphs.** A frame is a triple, a membership is an `rdf:type` triple, and an RDF list is a RIF list. A graph is interpreted under the profile it is imported with: Simple, RDF or RDFS. The strongest profile holds for all.
- **OWL.** A graph with an OWL profile is rejected. `owlProfiles: 'rdfs'` reads it under RDFS instead, which misses what only OWL entails.
- **Rules without end.** Rules that compute values can go on making facts, as `p(x + 1) :- p(x)` does. `Reasoner.make` then fails with a `RifLimitError` at `maxFacts` (1,000,000 by default) or `maxSteps` (50,000,000). `Reasoner.entails` still says yes to what follows before that.

## Queries (`@thomasfosterau/effect-rdf/sparql/rif`)

`RifStore` wraps a [store](sparql.md#storage-backends-storequadstore) so that queries are answered with what its graphs and rules entail, by the [RIF Core entailment regime](https://www.w3.org/TR/sparql11-entailment/#RIFCoreEntRegime). A graph names its rules with a `rif:usedWithProfile` triple, and the `Loader` finds them.

```ts
import { Loader } from '@thomasfosterau/effect-rdf/rif';
import { Engine, Results, Store } from '@thomasfosterau/effect-rdf/sparql';
import { RifStore } from '@thomasfosterau/effect-rdf/sparql/rif';

const query = Effect.fn('query')(function* (rif: string, turtle: string) {
  const uncles = yield* RifXml.parse(rif);
  const { dataset } = yield* Turtle.parse(`${turtle}
    <http://example.org/uncles.rif> <http://www.w3.org/2007/rif#usedWithProfile>
      <http://www.w3.org/ns/entailment/Simple> .`);
  const store = yield* RifStore.make(yield* Store.makeMemory(dataset)).pipe(
    Effect.provideService(
      Loader.Loader,
      Loader.make({ documents: { 'http://example.org/uncles.rif': uncles } }),
    ),
  );
  const found = yield* Engine.make(store).select(`
    PREFIX : <http://example.org/>
    SELECT ?uncle { :ann :uncle ?uncle }
  `);

  return yield* Results.collect(found); // ?uncle is :cat
});
```

`RifStore.layer()` does the same to the `QuadStore` in the context. `documents` adds rules that hold for every graph.

- Each graph that a pattern is matched against is reasoned with by itself; the graphs of a merged default graph are one.
- The `rif:usedWithProfile` triples are not part of the graph that queries see.
- A `rif:local` constant, and a list that a rule made, is a blank node in solutions.
- A query fails if the rules can't be loaded, are rejected, or reach a limit.
- Everything that follows is worked out at the first query, and kept for 16 graphs (`capacity`) until a change is made through the store: make updates through it, not through the store it wraps.

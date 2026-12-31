/** The examples in docs/owl.md, type-checked and run. Keep the two in step. */
import { assert, describe, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import { Term } from '@thomasfosterau/effect-rdf';
import { Ontology, Reasoner } from '@thomasfosterau/effect-rdf/owl';
import { Axiom } from '@thomasfosterau/effect-rdf/owl/Axiom';
import { ClassExpression } from '@thomasfosterau/effect-rdf/owl/ClassExpression';
import { Engine, Results, Store } from '@thomasfosterau/effect-rdf/sparql';
import { OwlStore } from '@thomasfosterau/effect-rdf/sparql/owl';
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

const query = Effect.fn('query')(function* (turtle: string) {
  const { dataset } = yield* Turtle.parse(turtle);
  const store = yield* OwlStore.make(yield* Store.makeMemory(dataset));
  const parents = yield* Engine.make(store).select(`
    PREFIX : <http://example.org/>
    SELECT ?x { ?x a :Parent }
  `);

  return yield* Results.collect(parents); // ?x is :ann
});

describe('docs/owl.md', () => {
  it.effect('reasons', () =>
    Effect.gen(function* () {
      const { consistent, entailed, parents } = yield* reason(family);
      assert.deepStrictEqual(
        [consistent, entailed, parents.map(({ key }) => key)],
        [true, true, [iri('ann').key]],
      );
    }),
  );

  it.effect('queries', () =>
    Effect.gen(function* () {
      const { bindings } = yield* query(family);
      assert.deepStrictEqual(
        bindings.map(({ map }) => map.get('x')?.key),
        [iri('ann').key],
      );
    }),
  );
});

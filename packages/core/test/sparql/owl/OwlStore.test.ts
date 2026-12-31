import { assert, describe, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Order from 'effect/Order';
import * as Result from 'effect/Result';
import * as Stream from 'effect/Stream';
import { Dataset, Term } from '@thomasfosterau/effect-rdf';
import { Engine, Results, Store } from '@thomasfosterau/effect-rdf/sparql';
import { OwlStore } from '@thomasfosterau/effect-rdf/sparql/owl';
import { TriG } from '@thomasfosterau/effect-rdf/turtle';

const PREFIXES = `
  PREFIX : <urn:>
  PREFIX owl: <http://www.w3.org/2002/07/owl#>
  PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
  PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
  PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
`;

const engineOf = (trig: string, options?: OwlStore.Options) =>
  Effect.gen(function* () {
    const { dataset } = yield* TriG.parse(PREFIXES + trig);
    const memory = yield* Store.makeMemory(dataset);
    const store = yield* OwlStore.make(memory, options);

    return { engine: Engine.make(store), memory, store };
  });

const short = (term: Term.GroundTerm): string => {
  if (Term.isLiteral(term)) return `"${term.value}"`;
  return Term.isNamedNode(term) ? term.value.replace(/^.*[#:]/, '') : '_:';
};

/** The rows of a query, each as its values in the order the variables are selected. */
const rows = (engine: Engine.SparqlEngineShape, query: string) =>
  Effect.gen(function* () {
    const { variables, bindings } = yield* Results.collect(yield* engine.select(PREFIXES + query));

    return Array.sort(
      bindings.map(({ map }) =>
        variables
          .map((name) => {
            const term = map.get(name);
            return term === undefined ? '-' : short(term);
          })
          .join(' '),
      ),
      Order.String,
    );
  });

const FAMILY = `
  :hasChild owl:inverseOf :hasParent ; rdfs:domain :Person ; rdfs:range :Person .
  :Parent owl:equivalentClass [ owl:onProperty :hasChild ; owl:someValuesFrom :Person ] .
  :Orphan rdfs:subClassOf :Person .
  :name a owl:DatatypeProperty . :nick rdfs:subPropertyOf :name .
  :bob :hasParent :ann ; :nick "Bob" . :eve a :Parent .
  :ann rdfs:label "Ann" .`;

describe('queries', () => {
  it.effect.each<readonly [string, string, ReadonlyArray<string>]>([
    ['instances', 'SELECT ?x { ?x a :Parent }', ['ann', 'eve']],
    // Eve has a child, but nothing is named that is one.
    ['a blank node, which has to be named', 'SELECT ?x { ?x :hasChild [] }', ['ann']],
    [
      'a class expression, which does not',
      'SELECT ?x { ?x a [ owl:onProperty :hasChild ; owl:someValuesFrom owl:Thing ] }',
      ['ann', 'eve'],
    ],
    [
      'the classes in an expression',
      'SELECT ?c { :ann a [ owl:onProperty :hasChild ; owl:someValuesFrom ?c ] }',
      ['Person', 'Thing'],
    ],
    [
      'classes by their place in the hierarchy',
      'SELECT ?c { ?c rdfs:subClassOf :Person }',
      ['Nothing', 'Orphan', 'Parent', 'Person'],
    ],
    [
      'equivalent classes',
      'SELECT ?c { ?c owl:equivalentClass [ owl:onProperty :hasChild ; owl:minCardinality 1 ] }',
      ['Parent'],
    ],
    [
      'properties of either kind',
      'SELECT ?p ?q { ?p rdfs:subPropertyOf ?q FILTER(?p != ?q) }',
      ['nick name'],
    ],
    [
      'the triples of an individual, stated or not',
      'SELECT ?p ?o { :bob ?p ?o }',
      ['hasParent ann', 'name "Bob"', 'nick "Bob"', 'type Person', 'type Thing'],
    ],
    ['annotations', 'SELECT ?x ?l { ?x a :Parent ; rdfs:label ?l }', ['ann "Ann"']],
    ['a triple that OWL gives no meaning', 'SELECT ?r { ?r owl:someValuesFrom :Person }', ['_:']],
    ['declared entities', 'SELECT ?p { ?p a owl:ObjectProperty }', ['hasChild', 'hasParent']],
    [
      'a property path',
      'SELECT ?c { :bob (^:hasChild)/rdf:type ?c }',
      ['Parent', 'Person', 'Thing'],
    ],
    [
      'the classes along a path',
      'SELECT ?c { :Orphan rdfs:subClassOf+ ?c }',
      ['Orphan', 'Person', 'Thing'],
    ],
    ['a literal by its value', 'SELECT ?x { ?x :name "Bob"^^xsd:string }', ['bob']],
    ['what is left out', 'SELECT ?x { ?x a :Person FILTER NOT EXISTS { ?x a :Parent } }', ['bob']],
    [
      'the property that a variable is, and not what is entailed of classes',
      'SELECT ?p ?o { VALUES ?p { :hasChild rdfs:subClassOf } ?s ?p ?o FILTER(?s IN (:ann, :Orphan)) }',
      ['hasChild bob', 'subClassOf Person'],
    ],
  ])('finds %s', ([, query, expected]) =>
    Effect.gen(function* () {
      const { engine } = yield* engineOf(FAMILY);
      assert.deepStrictEqual(yield* rows(engine, query), expected);
    }),
  );

  it.effect('gives a solution for each way of choosing a blank node', () =>
    Effect.gen(function* () {
      const { engine } = yield* engineOf(':a :p :b , :c . :p a owl:ObjectProperty .');
      assert.deepStrictEqual(yield* rows(engine, 'SELECT ?x { ?x :p [] }'), ['a', 'a']);
    }),
  );

  it.effect('takes each graph as an ontology of its own', () =>
    Effect.gen(function* () {
      const { engine } = yield* engineOf(`
        GRAPH :g { :A rdfs:subClassOf :B } GRAPH :h { :a a :A }`);
      const query = 'SELECT ?g { GRAPH ?g { :a a :B } }';
      assert.deepStrictEqual(yield* rows(engine, query), []);
      assert.deepStrictEqual(yield* rows(engine, 'SELECT ?x FROM :g FROM :h { ?x a :B }'), ['a']);
    }),
  );
});

describe('updates', () => {
  it.effect('change what is entailed, by what is stated', () =>
    Effect.gen(function* () {
      const { engine, memory } = yield* engineOf(':A rdfs:subClassOf :B . :a a :A .');
      const query = 'SELECT ?x { ?x a :B }';
      assert.deepStrictEqual(yield* rows(engine, query), ['a']);
      yield* engine.update(`${PREFIXES} INSERT DATA { :b a :A }`);
      assert.deepStrictEqual(yield* rows(engine, query), ['a', 'b']);
      // That they are in :B is entailed, not stated, so there is nothing to delete.
      yield* engine.update(`${PREFIXES} DELETE WHERE { ?x a :B }`);
      assert.deepStrictEqual(yield* rows(engine, query), ['a', 'b']);
      yield* engine.update(`${PREFIXES} DELETE { ?x a :A } WHERE { ?x a :B }`);
      assert.strictEqual((yield* memory.snapshot).size, 1);
      assert.deepStrictEqual(yield* rows(engine, query), []);
    }),
  );
});

describe('errors', () => {
  it.effect.each<readonly [string, string, OwlStore.Options]>([
    ['the ontology is inconsistent', ':A owl:disjointWith :B . :a a :A , :B .', {}],
    ['the graph is no ontology', ':A rdfs:subClassOf [] .', {}],
    ['it takes too long', ':a a [ owl:unionOf ( :A :B ) ] .', { maxSteps: 1 }],
  ])('fails when %s', ([, trig, options]) =>
    Effect.gen(function* () {
      const { engine } = yield* engineOf(trig, options);
      const result = yield* Effect.result(rows(engine, 'SELECT ?x { ?x a :A }'));
      assert.isTrue(Result.isFailure(result));
    }),
  );
});

it.effect('leaves what the graph states to be read as before', () =>
  Effect.gen(function* () {
    const { store, memory } = yield* engineOf(FAMILY);
    const stated = Dataset.fromIterable(yield* Stream.runCollect(store.match({})));
    assert.strictEqual(stated.size, (yield* memory.snapshot).size);
  }),
);

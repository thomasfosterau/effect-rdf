import { assert, describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import { Term } from '@thomasfosterau/effect-rdf';
import { Ontology, Reasoner } from '@thomasfosterau/effect-rdf/owl';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';
import { Axiom } from '../../src/owl/Axiom.ts';
import { ClassExpression } from '../../src/owl/ClassExpression.ts';

const PREFIXES = `
  @prefix : <urn:> .
  @prefix owl: <http://www.w3.org/2002/07/owl#> .
  @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
  @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
  @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
`;

const read = (turtle: string) =>
  Effect.flatMap(Turtle.parse(PREFIXES + turtle), ({ dataset }) => Ontology.fromDataset(dataset));

/** The axioms, other than declarations. */
const logical = ({ axioms }: Ontology.Ontology): ReadonlyArray<Axiom> =>
  axioms.filter((axiom) => !Predicate.isTagged(axiom, 'Declaration'));

const cls = (name: string) => ClassExpression.Class({ iri: Term.namedNode(`urn:${name}`) });

describe('Ontology.fromDataset', () => {
  it.effect('reads nested class expressions', () =>
    Effect.gen(function* () {
      const nested = yield* read(`
        :Parent owl:equivalentClass [
          owl:intersectionOf ( :Person [
            a owl:Restriction ; owl:onProperty [ owl:inverseOf :childOf ] ;
            owl:minQualifiedCardinality "2"^^xsd:nonNegativeInteger ; owl:onClass :Person
          ] )
        ] .`);
      expect(logical(nested)).toEqual([
        Axiom.EquivalentClasses({
          classes: [
            cls('Parent'),
            ClassExpression.ObjectIntersectionOf({
              operands: [
                cls('Person'),
                ClassExpression.ObjectCardinality({
                  bound: 'Min',
                  cardinality: 2,
                  property: { iri: Term.namedNode('urn:childOf'), inverse: true },
                  filler: cls('Person'),
                }),
              ],
            }),
          ],
        }),
      ]);
    }),
  );

  it.effect('tells an undeclared data property from an object property by its use', () =>
    Effect.gen(function* () {
      const { objectProperties, dataProperties } = Ontology.signature(
        yield* read(`
          :age rdfs:range xsd:integer . :years rdfs:subPropertyOf :age .
          :ann :name "Ann" ; :knows :bob . :knows rdfs:subPropertyOf :met .`),
      );
      assert.sameMembers(
        dataProperties.map(({ value }) => value),
        ['urn:age', 'urn:years', 'urn:name'],
      );
      assert.sameMembers(
        objectProperties.map(({ value }) => value),
        ['urn:knows', 'urn:met'],
      );
    }),
  );

  it.effect('ignores annotations, and sets aside triples that mean nothing', () =>
    Effect.gen(function* () {
      const ontology = yield* read(`
        :A rdfs:label "a" ; :note "n" . :note a owl:AnnotationProperty .
        :ann rdf:value 1 .`);
      assert.deepStrictEqual(logical(ontology), []);
      assert.deepStrictEqual(
        ontology.ignored.map((quad) => quad.predicate.value),
        ['http://www.w3.org/1999/02/22-rdf-syntax-ns#value'],
      );
    }),
  );

  it.effect.each<readonly [string, string]>([
    ['a class that describes nothing', ':A rdfs:subClassOf [] .'],
    ['a restriction of nothing', ':A rdfs:subClassOf [ owl:onProperty :p ] .'],
    ['a list with no end', ':A owl:equivalentClass [ owl:unionOf [ rdf:first :B ] ] .'],
    ['an expression inside itself', '_:c owl:complementOf _:c . :a a _:c .'],
    ['a cardinality below zero', ':A rdfs:subClassOf [ owl:onProperty :p ; owl:cardinality -1 ] .'],
  ])('rejects %s', ([, turtle]) =>
    Effect.map(Effect.result(read(turtle)), (result) => assert.isTrue(Result.isFailure(result))),
  );
});

describe('Reasoner.make', () => {
  it.effect.each<readonly [string, string]>([
    [
      'a cardinality of a transitive property',
      ':p a owl:TransitiveProperty . :a a [ owl:onProperty :p ; owl:maxCardinality 1 ] .',
    ],
    [
      'chains that define a property by itself',
      ':p owl:propertyChainAxiom ( :q :p :q ) . :a a [ owl:onProperty :p ; owl:allValuesFrom :A ] .',
    ],
  ])('rejects %s, which cannot be decided', ([, turtle]) =>
    Effect.gen(function* () {
      const ontology = yield* read(turtle);
      const result = yield* Effect.result(Reasoner.make(ontology));
      assert.isTrue(Result.isFailure(result));
    }),
  );
});

import { assert, describe, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import { Term } from '@thomasfosterau/effect-rdf';
import { Ontology, Reasoner } from '@thomasfosterau/effect-rdf/owl';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';

const PREFIXES = `
  @prefix : <urn:> .
  @prefix owl: <http://www.w3.org/2002/07/owl#> .
  @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
  @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
  @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
`;

const read = (turtle: string) =>
  Effect.flatMap(Turtle.parse(PREFIXES + turtle), ({ dataset }) => Ontology.fromDataset(dataset));

const reasonerOf = (turtle: string, options?: Reasoner.Options) =>
  Effect.flatMap(read(turtle), (ontology) => Reasoner.make(ontology, options));

const cls = (name: string) => ({ _tag: 'Class' as const, iri: Term.namedNode(`urn:${name}`) });

/** Whether an ontology entails all that another graph says. */
const entails = (turtle: string, conclusion: string) =>
  Effect.gen(function* () {
    const reasoner = yield* reasonerOf(turtle);
    const { axioms } = yield* read(conclusion);

    return yield* Effect.map(
      Effect.forEach(
        axioms.filter((axiom) => !Predicate.isTagged(axiom, 'Declaration')),
        reasoner.entails,
        { concurrency: 1 },
      ),
      (held) => Array.isReadonlyArrayNonEmpty(held) && held.every(Boolean),
    );
  });

describe('entails', () => {
  it.effect.each<readonly [string, string, string]>([
    [
      'reasons by cases',
      ':a a [ owl:unionOf ( :B :C ) ] . :B rdfs:subClassOf :D . :C rdfs:subClassOf :D .',
      ':a a :D .',
    ],
    [
      'reasons by cases over an individual nothing is known of',
      // Someone unmarried looks at someone married, whether or not bob is.
      `:ann :sees :bob . :bob :sees :cat . :ann a :M . :cat a [ owl:complementOf :M ] .`,
      `[] a owl:NegativePropertyAssertion ; owl:sourceIndividual :ann ;
          owl:assertionProperty owl:bottomObjectProperty ; owl:targetIndividual :ann .
       [ owl:intersectionOf ( [ owl:oneOf ( :ann :bob :cat ) ] [ owl:oneOf ( :cat ) ] ) ]
          rdfs:subClassOf [ owl:complementOf :M ] .`,
    ],
    [
      'follows a property chain',
      `:uncle owl:propertyChainAxiom ( :parent :brother ) .
       :a :parent :b . :b :brother :c .`,
      ':a :uncle :c .',
    ],
    [
      'merges the values of a functional property',
      ':p a owl:FunctionalProperty . :a :p :b , :c . :b :q :d .',
      ':b owl:sameAs :c . :c :q :d .',
    ],
    [
      'counts',
      `:a a [ owl:onProperty :p ; owl:maxCardinality 2 ] ; :p :b , :c , :d .
       :b owl:differentFrom :c . :c owl:differentFrom :d .`,
      ':b owl:sameAs :d .',
    ],
    [
      'closes a class by listing its members',
      `:Size owl:oneOf ( :s :m ) . :shirt :size [ a :Size ] ; a [
         owl:onProperty :size ; owl:allValuesFrom [ owl:complementOf [ owl:oneOf ( :s ) ] ]
       ] .`,
      ':shirt :size :m .',
    ],
    [
      'identifies named individuals by a key',
      `:Person owl:hasKey ( :id ) . :a a :Person ; :id 7 . :b a :Person ; :id "07"^^xsd:integer .`,
      ':a owl:sameAs :b .',
    ],
    [
      'finds a value from the facets of two ranges',
      `:n rdfs:range [ a rdfs:Datatype ; owl:onDatatype xsd:integer ;
         owl:withRestrictions ( [ xsd:minInclusive 5 ] [ xsd:maxExclusive 6 ] ) ] .
       :a a [ owl:onProperty :n ; owl:minCardinality 1 ] .`,
      ':a :n 5 .',
    ],
    [
      'does not tell two decimals of one value apart',
      ':n a owl:FunctionalProperty , owl:DatatypeProperty . :a :n 1 , 1.0 .',
      ':a :n 1.00 .',
    ],
    [
      'knows how property characteristics carry over to subproperties',
      ':p a owl:FunctionalProperty , owl:ObjectProperty . :q rdfs:subPropertyOf :p .',
      ':q a owl:FunctionalProperty .',
    ],
  ])('%s', ([, premises, conclusion]) =>
    Effect.map(entails(premises, conclusion), (holds) => assert.isTrue(holds)),
  );

  it.effect.each<readonly [string, string, string]>([
    ['two names may be of one individual', ':a :p :b , :c .', ':b owl:differentFrom :c .'],
    ['what is not stated is not false', ':a a :A . :b a :B .', ':b a [ owl:complementOf :A ] .'],
    ['an anonymous individual may be any other', ':a :p [ a :B ] . :b a :B .', ':a :p :b .'],
    [
      'a key says nothing of individuals without a name',
      `:Person owl:hasKey ( :id ) . :a a :Person ; :id 7 ; :knows :c .
       :a a [ owl:onProperty :likes ; owl:someValuesFrom [
         owl:intersectionOf ( :Person [ owl:onProperty :id ; owl:hasValue 7 ] ) ] ] .`,
      ':a :likes :a .',
    ],
  ])('not, as %s', ([, premises, conclusion]) =>
    Effect.map(entails(premises, conclusion), (holds) => assert.isFalse(holds)),
  );
});

describe('isConsistent', () => {
  it.effect.each<readonly [string, string, boolean]>([
    ['disjoint classes that share a member', ':A owl:disjointWith :B . :a a :A , :B .', false],
    [
      'a boolean with three values',
      `:flag rdfs:range xsd:boolean . :a a [ owl:onProperty :flag ; owl:minCardinality 3 ] .`,
      false,
    ],
    // Every element has a successor and only one predecessor, but the first has none.
    [
      'an ontology that only infinite models satisfy',
      `:next a owl:InverseFunctionalProperty . :next rdfs:range :Later .
       owl:Thing rdfs:subClassOf [ owl:onProperty :next ; owl:someValuesFrom owl:Thing ] .
       :zero a [ owl:complementOf :Later ] .`,
      true,
    ],
  ])('settles %s', ([, turtle, expected]) =>
    Effect.gen(function* () {
      const reasoner = yield* reasonerOf(turtle);
      assert.strictEqual(yield* reasoner.isConsistent, expected);
    }),
  );
});

describe('Reasoner', () => {
  it.effect('finds that a cow that eats sheep is mad, so no such vegetarian exists', () =>
    Effect.gen(function* () {
      const reasoner = yield* reasonerOf(`
        :Vegetarian owl:equivalentClass [
          owl:onProperty :eats ; owl:allValuesFrom [ owl:complementOf :Animal ] ] .
        :Cow rdfs:subClassOf :Vegetarian , :Animal .
        :Sheep rdfs:subClassOf :Animal .
        :MadCow owl:equivalentClass [ owl:intersectionOf (
          :Cow [ owl:onProperty :eats ; owl:someValuesFrom :Sheep ] ) ] .`);
      assert.isTrue(yield* reasoner.isSatisfiable(cls('Cow')));
      assert.isFalse(yield* reasoner.isSatisfiable(cls('MadCow')));
      assert.sameMembers(
        (yield* reasoner.subClasses(cls('Cow'))).map(({ value }) => value),
        ['urn:Cow', 'urn:MadCow', 'http://www.w3.org/2002/07/owl#Nothing'],
      );
    }),
  );

  // Each successor is made in a group of distinct ones: looking for as many distinct ones by any
  // other way missed them, and more were made for ever.
  it.effect('recognises the distinct successors it has made', () =>
    Effect.gen(function* () {
      const reasoner = yield* reasonerOf(
        `:s a owl:ReflexiveProperty . :r a owl:ObjectProperty .
         owl:Thing rdfs:subClassOf
           [ owl:onProperty :s ; owl:minQualifiedCardinality 2 ;
             owl:onClass [ owl:complementOf [ owl:oneOf ( :b ) ] ] ] ,
           [ owl:onProperty :r ; owl:qualifiedCardinality 2 ; owl:onClass [
             owl:onProperty [ owl:inverseOf :s ] ; owl:hasValue :b ] ] .`,
        { maxSteps: 20_000 },
      );
      assert.isTrue(yield* reasoner.isConsistent);
    }),
  );

  it.effect('gives up a question that takes too long, and can still be asked others', () =>
    Effect.gen(function* () {
      const ontology = yield* read(':a a [ owl:unionOf ( :A :B ) ] ; :p :b .');
      const reasoner = yield* Reasoner.make(ontology, { maxSteps: 1 });
      assert.isTrue(Result.isFailure(yield* Effect.result(reasoner.isConsistent)));
      const patient = yield* Reasoner.make(ontology);
      assert.isTrue(yield* patient.isConsistent);
    }),
  );

  it.effect('answers questions asked at once, and after one is interrupted', () =>
    Effect.gen(function* () {
      const reasoner = yield* reasonerOf(
        ':A rdfs:subClassOf :B . :a a :A . :c a [ owl:unionOf ( :A :B ) ] .',
      );
      const type = cls('B');
      const fiber = yield* Effect.forkChild(reasoner.instances(type));
      yield* Fiber.interrupt(fiber);
      const answers = yield* Effect.all([reasoner.instances(type), reasoner.instances(type)], {
        concurrency: 'unbounded',
      });
      answers.forEach((found) =>
        assert.sameMembers(
          found.map(({ value }) => value),
          ['urn:a', 'urn:c'],
        ),
      );
    }),
  );
});

/** An ontology where `:n` of `:a` is in every one of the ranges. */
const valued = (...ranges: ReadonlyArray<string>): string =>
  [
    ':n a owl:DatatypeProperty . :a a [ owl:onProperty :n ; owl:cardinality 1 ] .',
    ...ranges.map((range) => `:n rdfs:range ${range} .`),
  ].join('\n');

const restricted = (datatype: string, facets: string): string =>
  `[ a rdfs:Datatype ; owl:onDatatype ${datatype} ; owl:withRestrictions ( ${facets} ) ]`;

const not = (range: string): string => `[ a rdfs:Datatype ; owl:datatypeComplementOf ${range} ]`;

describe('data ranges', () => {
  it.effect.each<readonly [string, ReadonlyArray<string>, string]>([
    [
      'a string by its pattern and length',
      [restricted('xsd:string', '[ xsd:pattern "a*b" ] [ xsd:length 3 ]')],
      '"aab"',
    ],
    [
      'a string by a pattern where ^ and $ are characters',
      [restricted('xsd:string', String.raw`[ xsd:pattern "^[$^]\\$" ] [ xsd:pattern ".\\^." ]`)],
      '"^^$"',
    ],
    [
      'a string by the pattern it does not match',
      [
        restricted('xsd:string', '[ xsd:pattern "[ab]" ]'),
        not(restricted('xsd:string', '[ xsd:pattern "a+" ]')),
      ],
      '"b"',
    ],
    [
      'a string by its length and what it is not',
      [
        restricted('xsd:token', '[ xsd:pattern "x? ?" ]'),
        not('[ a rdfs:Datatype ; owl:oneOf ( "" ) ]'),
      ],
      '"x"',
    ],
    [
      'a decimal between two bounds',
      [restricted('xsd:decimal', '[ xsd:minInclusive 0.5 ] [ xsd:maxInclusive 0.50 ]')],
      '0.5',
    ],
    [
      'a rational that is no decimal',
      [
        restricted(
          'owl:rational',
          '[ xsd:minInclusive "1/3"^^owl:rational ] [ xsd:maxInclusive "2/6"^^owl:rational ]',
        ),
      ],
      '"1/3"^^owl:rational',
    ],
    [
      'the float between two others',
      [
        restricted(
          'xsd:float',
          '[ xsd:minExclusive "1.0"^^xsd:float ] [ xsd:maxExclusive "1.0000002384185791"^^xsd:float ]',
        ),
      ],
      '"1.0000001192092896"^^xsd:float',
    ],
    [
      'the double that no facet allows',
      ['xsd:double', not(restricted('xsd:double', '[ xsd:minInclusive "-INF"^^xsd:double ]'))],
      '"NaN"^^xsd:double',
    ],
    [
      'a time without a timezone',
      [
        restricted(
          'xsd:dateTime',
          '[ xsd:minInclusive "2024-02-29T12:00:00"^^xsd:dateTime ] [ xsd:maxInclusive "2024-02-29T12:00:00.0"^^xsd:dateTime ]',
        ),
      ],
      '"2024-02-29T12:00:00"^^xsd:dateTime',
    ],
  ])('leave only %s', ([, ranges, value]) =>
    Effect.map(
      entails(valued(...ranges), `:n a owl:DatatypeProperty . :a :n ${value} .`),
      (holds) => assert.isTrue(holds),
    ),
  );

  it.effect.each<readonly [string, ReadonlyArray<string>, boolean]>([
    [
      'integers between two neighbours',
      [restricted('xsd:integer', '[ xsd:minExclusive 1 ] [ xsd:maxExclusive 2 ]')],
      false,
    ],
    [
      'decimals between them',
      [restricted('xsd:decimal', '[ xsd:minExclusive 1 ] [ xsd:maxExclusive 2 ]')],
      true,
    ],
    [
      'a string that is too long for its pattern',
      [restricted('xsd:string', '[ xsd:pattern "a{0,3}" ] [ xsd:minLength 4 ]')],
      false,
    ],
    [
      'language tags outside of a range',
      [restricted('xsd:language', '[ xsd:pattern "en" ]'), not('xsd:language')],
      false,
    ],
    [
      'a tagged string in another language',
      [restricted('rdf:langString', '[ rdf:langRange "en" ]')],
      true,
    ],
    ['a number that is also a string', ['xsd:integer', 'xsd:string'], false],
    [
      // Without a timezone it may be up to 14 hours either way.
      'a time a day later than itself',
      [
        restricted(
          'xsd:dateTime',
          '[ xsd:minInclusive "2024-01-02T00:00:00Z"^^xsd:dateTime ] [ xsd:maxInclusive "2024-01-01T00:00:00Z"^^xsd:dateTime ]',
        ),
      ],
      false,
    ],
    [
      'a time with a timezone, given bounds without one',
      [
        restricted(
          'xsd:dateTimeStamp',
          '[ xsd:minInclusive "2024-01-01T00:00:00"^^xsd:dateTime ] [ xsd:maxInclusive "2024-01-02T00:00:00"^^xsd:dateTime ]',
        ),
      ],
      false,
    ],
  ])('tell whether there are %s', ([, ranges, expected]) =>
    Effect.gen(function* () {
      const reasoner = yield* reasonerOf(valued(...ranges));
      assert.strictEqual(yield* reasoner.isConsistent, expected);
    }),
  );

  it.effect.each<readonly [string, string, string]>([
    ['xsd:length 2', 'xsd:string', '"abc"'],
    ['xsd:maxLength 2', 'xsd:hexBinary', '"000000"^^xsd:hexBinary'],
    ['xsd:maxLength 2', 'xsd:base64Binary', '"AAAA"^^xsd:base64Binary'],
    ['xsd:pattern "a+"', 'xsd:string', '"ab"'],
    ['rdf:langRange "en"', 'rdf:langString', '"chat"@fr'],
    ['xsd:maxExclusive "1"^^xsd:double', 'xsd:double', '"NaN"^^xsd:double'],
    [
      'xsd:maxInclusive "2024-01-01T00:00:00Z"^^xsd:dateTime',
      'xsd:dateTime',
      '"2024-01-01T01:00:00-01:00"^^xsd:dateTime',
    ],
    ['xsd:maxInclusive 2', 'xsd:integer', '3'],
  ])('%s of %s is not of %s', ([facet, datatype, value]) =>
    Effect.gen(function* () {
      const reasoner = yield* reasonerOf(
        `:n a owl:DatatypeProperty ; rdfs:range ${restricted(datatype, `[ ${facet} ]`)} . :a :n ${value} .`,
      );
      assert.isFalse(yield* reasoner.isConsistent);
    }),
  );
});

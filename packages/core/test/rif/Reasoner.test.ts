import { assert, describe, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import { Dataset, Rdfs, Term, Vocab } from '@thomasfosterau/effect-rdf';
import { Combination, Document, Reasoner } from '@thomasfosterau/effect-rdf/rif';
import {
  all,
  any,
  atom,
  call,
  combine,
  constant,
  equal,
  exists,
  frame,
  iri,
  lines,
  list,
  local,
  rule,
  solutions,
  test,
  text,
  typed,
} from './support/rules.ts';

const { fact } = Document;

const reason = (...args: Parameters<typeof combine>) =>
  Effect.flatMap(combine(...args), (combination) => Reasoner.make(combination));

const count = atom('count', typed(0));
/** Counts up without end. */
const counting: ReadonlyArray<Document.Rule> = [
  fact(count),
  rule(atom('count', call('numeric-add', '?n', typed(1))), atom('count', '?n')),
];

describe('rules', () => {
  it.effect('are applied until nothing new follows', () =>
    Effect.gen(function* () {
      const reasoner = yield* reason([
        fact(atom('edge', 'a', 'b')),
        fact(atom('edge', 'b', 'c')),
        fact(atom('edge', 'c', 'a')),
        rule(atom('path', '?x', '?y'), atom('edge', '?x', '?y')),
        rule(atom('path', '?x', '?z'), atom('path', '?x', '?y'), atom('path', '?y', '?z')),
      ]);
      assert.deepStrictEqual(yield* solutions(reasoner, atom('path', 'a', '?y')), [
        'y=a',
        'y=b',
        'y=c',
      ]);
      assert.deepStrictEqual(yield* solutions(reasoner, atom('path', '?x', '?x')), [
        'x=a',
        'x=b',
        'x=c',
      ]);
    }),
  );

  it.effect('can have alternatives, and variables of an inner scope', () =>
    Effect.gen(function* () {
      const reasoner = yield* reason([
        fact(atom('p', 'a')),
        fact(atom('q', 'b')),
        fact(atom('r', 'c')),
        rule(atom('s', '?x'), any(atom('p', '?x'), atom('q', '?x'))),
        // The outer and the inner `?x` are two variables.
        rule(atom('t', '?x'), atom('p', '?x'), exists('x', atom('r', '?x'))),
      ]);
      assert.deepStrictEqual(yield* solutions(reasoner, atom('s', '?x')), ['x=a', 'x=b']);
      assert.deepStrictEqual(yield* solutions(reasoner, atom('t', '?x')), ['x=a']);
      assert.isTrue(yield* reasoner.entails(all()));
      assert.isFalse(yield* reasoner.entails(any()));
    }),
  );

  it.effect('compare literals by value', () =>
    Effect.gen(function* () {
      const reasoner = yield* reason([fact(atom('p', typed('01')))]);
      assert.isTrue(yield* reasoner.entails(atom('p', typed('1'))));
      assert.isTrue(yield* reasoner.entails(atom('p', typed('1.0', 'decimal'))));
      assert.isFalse(yield* reasoner.entails(atom('p', typed('1', 'double'))));
      assert.isFalse(yield* reasoner.entails(atom('p', text('1'))));
    }),
  );

  it.effect('tell predicates with different numbers of arguments apart', () =>
    Effect.gen(function* () {
      const reasoner = yield* reason([fact(atom('p', 'a')), fact(atom('p', 'a', 'b'))]);
      assert.deepStrictEqual(yield* solutions(reasoner, atom('p', '?x')), ['x=a']);
    }),
  );

  it.effect('keep the local constants of a document to it', () =>
    Effect.gen(function* () {
      const reasoner = yield* Reasoner.make(
        yield* Combination.make([
          Document.make([fact(atom('p', local('x')))]),
          Document.make([fact(atom('q', local('x')))]),
        ]),
      );
      assert.isTrue(yield* reasoner.entails(exists('x', atom('p', '?x'))));
      assert.isFalse(yield* reasoner.entails(atom('p', local('x'))));
      assert.isFalse(yield* reasoner.entails(all(atom('p', '?x'), atom('q', '?x'))));
    }),
  );

  it.effect.each<readonly [string, ReadonlyArray<Document.Rule>]>([
    ['a variable only in the conclusion', [rule(atom('p', '?x'))]],
    ['a variable only in a test', [rule(atom('p', 'a'), test('is-literal-string', '?x'))]],
    [
      'a variable that only one alternative binds',
      [rule(atom('p', '?x'), any(atom('q', '?x'), atom('q', 'a')))],
    ],
    [
      'variables that only have each other',
      [rule(atom('p', '?x'), equal('?x', call('numeric-add', '?y', typed(1))), equal('?y', '?x'))],
    ],
    ['a name that is no built-in', [rule(atom('p', 'a'), test('no-such-thing', 'b'))]],
    ['too many arguments for a built-in', [rule(atom('p', call('numeric-add', typed(1))))]],
    ['a predicate that is also an individual', [fact(atom('p', 'p'))]],
    [
      'a predicate that is an individual elsewhere',
      [fact(atom('p', 'a')), rule(atom('q', 'b'), frame('b', 'c', 'p'))],
    ],
    [
      'more alternatives than can be written out',
      [
        rule(
          atom('p', 'a'),
          ...Array.makeBy(20, (index) => any(atom('q', typed(index)), atom('r', typed(index)))),
        ),
      ],
    ],
  ])('are rejected for %s', ([, rules]) =>
    Effect.gen(function* () {
      assert.strictEqual((yield* Effect.flip(reason(rules)))._tag, 'RifError');
    }),
  );

  it.effect('may find a variable through an equation, either way round', () =>
    Effect.gen(function* () {
      const reasoner = yield* reason([
        fact(atom('p', typed(1))),
        rule(
          atom('q', '?y'),
          equal(call('numeric-add', '?x', typed(1)), '?z'),
          equal('?z', '?y'),
          atom('p', '?x'),
        ),
      ]);
      assert.deepStrictEqual(yield* solutions(reasoner, atom('q', '?y')), ['y=2']);
    }),
  );
});

describe('limits', () => {
  it.effect.each<readonly [string, Reasoner.Options]>([
    ['facts', { maxFacts: 1000 }],
    ['steps', { maxSteps: 1000 }],
  ])('on %s end rules that go on for ever', ([, options]) =>
    Effect.gen(function* () {
      const combination = yield* combine(counting);
      assert.strictEqual(
        (yield* Effect.flip(Reasoner.make(combination, options)))._tag,
        'RifLimitError',
      );
    }),
  );

  it.effect('are not reached when what is asked is found first', () =>
    Effect.gen(function* () {
      const combination = yield* combine(counting);
      const ask = (condition: Document.Formula) =>
        Reasoner.entails(combination, condition, { maxSteps: 100_000 });
      assert.isTrue(yield* ask(atom('count', typed(100))));
      assert.isTrue(yield* ask(equal(typed(1), typed('1.0', 'decimal'))));
      assert.strictEqual((yield* Effect.flip(ask(atom('count', typed(-1)))))._tag, 'RifLimitError');
    }),
  );

  it.effect('stop values that grow without end', () =>
    Effect.gen(function* () {
      const growing = [
        fact(atom('p', text('aaaaaaaaaaaaaaaa'))),
        rule(atom('p', call('concat', '?x', '?x')), atom('p', '?x')),
      ];
      const squaring = [
        fact(atom('p', typed(12345))),
        rule(atom('p', call('numeric-multiply', '?x', '?x')), atom('p', '?x')),
      ];
      const nesting = [
        fact(atom('p', 'a')),
        rule(atom('p', call('make-list', '?x')), atom('p', '?x')),
      ];
      const errors = yield* Effect.forEach(
        [growing, squaring, nesting],
        (rules) => Effect.flip(reason(rules)),
        { concurrency: 1 },
      );
      assert.deepStrictEqual(
        errors.map(({ _tag }) => _tag),
        ['RifLimitError', 'RifLimitError', 'RifLimitError'],
      );
    }),
  );

  it.effect('apply to each question', () =>
    Effect.gen(function* () {
      const combination = yield* combine(
        Array.makeBy(100, (index) => fact(atom('p', typed(index)))),
      );
      const reasoner = yield* Reasoner.make(combination, { maxSteps: 2000 });
      const product = all(atom('p', '?x'), atom('p', '?y'));
      assert.strictEqual((yield* Effect.flip(reasoner.solutions(product)))._tag, 'RifLimitError');
      assert.isTrue(yield* reasoner.entails(product));
    }),
  );
});

describe('graphs', () => {
  it.effect('are matched by frames and memberships, which add to them', () =>
    Effect.gen(function* () {
      const reasoner = yield* reason(
        [
          rule(
            frame('?x', 'uncle', '?z'),
            frame('?x', 'parent', '?y'),
            frame('?y', 'brother', '?z'),
          ),
          // Stated already, so it is not among what is inferred.
          fact(frame('ann', 'parent', 'bob')),
          // RDF has no triple with a literal for its subject.
          rule(frame('?n', 'nameOf', '?x'), frame('?x', 'name', '?n')),
        ],
        [':ann :parent :bob ; :name "Ann" . :bob :brother :cat ; a :Man .'],
      );
      assert.deepStrictEqual(lines(reasoner.inferred), ['<urn:ann> <urn:uncle> <urn:cat> .']);
      assert.deepStrictEqual(
        yield* solutions(
          reasoner,
          Document.Formula.Member({
            instance: Document.Expression.Variable({ name: 'x' }),
            class: iri('Man'),
          }),
        ),
        ['x=bob'],
      );
      assert.deepStrictEqual(yield* solutions(reasoner, frame(text('Ann'), 'nameOf', '?x')), [
        'x=ann',
      ]);
    }),
  );

  it.effect('keep their blank nodes apart', () =>
    Effect.gen(function* () {
      const reasoner = yield* reason([], ['_:x :p :a .', '_:x :q :a .']);
      assert.isTrue(yield* reasoner.entails(frame('?x', 'p', 'a')));
      assert.isFalse(yield* reasoner.entails(all(frame('?x', 'p', 'a'), frame('?x', 'q', 'a'))));
    }),
  );

  it.effect('have lists that are RIF lists, and the other way round', () =>
    Effect.gen(function* () {
      const reasoner = yield* reason(
        [
          fact(frame('s', 'made', list('a', list('b')))),
          fact(frame('s', 'none', list())),
          rule(frame('?x', 'reversed', call('reverse', '?l')), frame('?x', 'list', '?l')),
        ],
        [':x :list ( :a ( :b ) 1 ) .'],
      );
      const { first, nil, rest } = Vocab.rdf;
      assert.isTrue(yield* reasoner.entails(frame('x', 'list', list('a', list('b'), typed(1)))));
      assert.isTrue(yield* reasoner.entails(frame('s', 'none', constant(nil))));
      assert.isTrue(
        yield* reasoner.entails(
          all(
            frame('s', 'made', '?l'),
            frame('?l', constant(rest), '?r'),
            frame('?r', constant(rest), constant(nil)),
            frame('?r', constant(first), list('b')),
          ),
        ),
      );
      assert.deepStrictEqual(yield* solutions(reasoner, frame('x', 'reversed', '?l')), [
        'l=(1 (b) a)',
      ]);
    }),
  );

  it.effect('can have broken lists, which are only triples', () =>
    Effect.gen(function* () {
      const reasoner = yield* reason(
        [],
        [
          `PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
           :s :loop _:a ; :fork _:b ; :open _:c .
           _:a rdf:first 1 ; rdf:rest _:a .
           _:b rdf:first 1, 2 ; rdf:rest () .
           _:c rdf:first 1 ; rdf:rest :elsewhere .`,
        ],
      );
      const isList = (key: string) =>
        reasoner.entails(all(frame('s', key, '?l'), test('is-list', '?l')));
      assert.deepStrictEqual(
        yield* Effect.forEach(['loop', 'fork', 'open'], isList, { concurrency: 1 }),
        [false, false, false],
      );
      assert.isTrue(
        yield* reasoner.entails(
          all(frame('s', 'loop', '?l'), frame('?l', constant(Vocab.rdf.rest), '?l')),
        ),
      );
    }),
  );

  it.effect('are interpreted under the profile they come with', () =>
    Effect.gen(function* () {
      const turtle = [
        'PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> :x a :A ; :age 1 . :A rdfs:subClassOf :B . :p rdfs:domain :C .',
      ];
      const rules = [fact(frame('y', 'p', 'z'))];
      const { Property, type } = Vocab.rdf;
      const typesIn = (profile: string) =>
        Effect.gen(function* () {
          const reasoner = yield* reason(rules, turtle, profile);
          return yield* Effect.forEach(
            [
              frame('x', constant(type), 'B'),
              frame('y', constant(type), 'C'),
              frame('p', constant(type), constant(Property)),
              frame(typed(1), constant(type), constant(Vocab.xsd.integer)),
            ],
            reasoner.entails,
            { concurrency: 1 },
          );
        });
      const { RDF, RDFS, Simple } = Combination.profiles;
      assert.deepStrictEqual(yield* typesIn(Simple), [false, false, false, false]);
      assert.deepStrictEqual(yield* typesIn(RDF), [false, false, true, false]);
      assert.deepStrictEqual(yield* typesIn(RDFS), [true, true, true, true]);
    }),
  );

  it.effect('have the RDFS closure that `Rdfs` gives them', () =>
    Effect.gen(function* () {
      const graph = `
        PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
        PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
        :x a :A ; :p :y ; :age 1, "a"@en ; rdf:_3 :z ; :list ( :a :b ) ; rdf:_1 <<( :a :b 1 )>> .
        :A rdfs:subClassOf :B . :B rdfs:subClassOf :C . :C rdfs:subClassOf :A .
        :p rdfs:subPropertyOf :q ; rdfs:domain :D . :q rdfs:range :E .
        :datatype a rdfs:Datatype . :member a rdfs:ContainerMembershipProperty .`;
      const combination = yield* combine([], [graph], Combination.profiles.RDFS);
      const { inferred } = yield* Reasoner.make(combination);
      const dataset = Array.reduce(combination.graphs, Dataset.empty, (merged, next) =>
        Dataset.union(merged, next.dataset),
      );
      const expected = Dataset.difference(Rdfs.closure(dataset, { full: true }), dataset);
      assert.deepStrictEqual(lines(Dataset.difference(expected, inferred)), ['']);
      assert.deepStrictEqual(lines(Dataset.difference(inferred, expected)), ['']);
    }),
  );

  it.effect('are rejected under a profile that is not supported, unless told to read OWL', () =>
    Effect.gen(function* () {
      const combination = yield* combine([], [''], 'http://www.w3.org/ns/entailment/OWL-Direct');
      assert.strictEqual((yield* Effect.flip(Reasoner.make(combination)))._tag, 'RifError');
      yield* Reasoner.make(combination, { owlProfiles: 'rdfs' });
      const unknown = yield* combine([], [''], 'urn:unknown');
      assert.strictEqual(
        (yield* Effect.flip(Reasoner.make(unknown, { owlProfiles: 'rdfs' })))._tag,
        'RifError',
      );
    }),
  );

  it.effect('may hold triple terms', () =>
    Effect.gen(function* () {
      const reasoner = yield* reason([], [':r :says <<( :a :b _:x )>> . _:x :p :o .']);
      const [row] = yield* reasoner.solutions(frame('r', 'says', '?t'));
      assert.isTrue(Term.isTerm(row?.['t']) && Term.isTriple(row['t']));
    }),
  );
});

import * as Option from 'effect/Option';
import { describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Equal from 'effect/Equal';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Dataset from '@thomasfosterau/effect-rdf/Dataset';
import * as CoreIsomorphism from '@thomasfosterau/effect-rdf/Isomorphism';
import * as PrefixMap from '@thomasfosterau/effect-rdf/PrefixMap';
import * as Term from '@thomasfosterau/effect-rdf/Term';
import { rdf, xsd } from '@thomasfosterau/effect-rdf/Vocab';
import { Isomorphism, Mapping, Model, N3, Reasoner, Vocab } from '../../src/n3/index.ts';

const EX = 'http://example.org/';
const ex = (local: string) => Term.namedNode(EX + local);
const prefix = `@prefix : <${EX}> .\n`;

const parse = (text: string) => Effect.runSync(N3.parse(prefix + text));
const statements = (text: string) => parse(text).formula.statements;
const keys = (text: string) => statements(text).map((statement) => statement.key);

describe('N3.parse', () => {
  it.effect('parses Turtle-style triples', () =>
    Effect.gen(function* () {
      const doc = yield* N3.parse(`${prefix}:a :b :c, :d ; a :T .`);
      expect(doc.formula.statements.map((statement) => statement.key)).toEqual([
        `<${EX}a> <${EX}b> <${EX}c>`,
        `<${EX}a> <${EX}b> <${EX}d>`,
        `<${EX}a> <${rdf.type.value}> <${EX}T>`,
      ]);
      expect(PrefixMap.get(doc.prefixes, '')._tag).toBe('Some');
    }),
  );

  it.each([
    [':a.b :p :c.', [`<${EX}a.b> <${EX}p> <${EX}c>`]],
    [':a..b :p :c.', [`<${EX}a..b> <${EX}p> <${EX}c>`]],
    [':a%20b :p :c\\-d.', [`<${EX}a%20b> <${EX}p> <${EX}c-d>`]],
    [':é :p :xé.', [`<${EX}é> <${EX}p> <${EX}xé>`]],
    [': : :_x.', [`<${EX}> <${EX}> <${EX}_x>`]],
    [':a :p :b:c, :0 .', [`<${EX}a> <${EX}p> <${EX}b:c>`, `<${EX}a> <${EX}p> <${EX}0>`]],
  ])('reads prefixed names, plain ASCII or not, alike: %s', (text, expected) => {
    expect(keys(text)).toEqual(expected);
  });

  it('parses formulas, variables and rule shorthands', () => {
    const rule = Array.getUnsafe(statements('{ ?x a :Man } => { ?x a :Mortal } .'), 0);
    expect(rule.predicate).toEqual(Vocab.log.implies);
    expect(Model.isFormula(rule.subject)).toBe(true);
    expect(Model.variables(rule).map((variable) => variable.value)).toEqual(['x']);
    expect(statements(':a <= :b .')[0]?.predicate).toEqual(Vocab.log.isImpliedBy);
    expect(statements(':a = :b .')[0]?.predicate).toEqual(Vocab.sameAs);
  });

  it('treats the empty formula as the literal true', () => {
    expect(statements(':a :b {} .')[0]?.object).toEqual(Term.literal('true', xsd.boolean));
  });

  it('expands paths left to right', () => {
    const [s1, s2, s3] = statements(':joe!:hasMother^:hasMother a :Person .');
    expect(s1?.subject).toEqual(ex('joe'));
    expect(s1?.predicate).toEqual(ex('hasMother'));
    const s1Object = s1?.object;
    expect(s1Object).toBeDefined();
    expect(s2?.predicate).toEqual(ex('hasMother'));
    expect(s2?.object).toEqual(s1Object);
    expect(s3?.subject).toEqual(s2?.subject);
    expect(s3?.subject).toBeDefined();
    expect(s3?.object).toEqual(ex('Person'));
  });

  it('supports inverse predicates', () => {
    const expected = [`<${EX}b> <${EX}p> <${EX}a>`];
    expect(keys(':a is :p of :b .')).toEqual(expected);
    expect(keys(':a <- :p :b .')).toEqual(expected);
    expect(keys(':a @is :p @of :b .')).toEqual(expected);
    expect(keys(':a has :p :b .')).toEqual([`<${EX}a> <${EX}p> <${EX}b>`]);
  });

  it('supports IRI property lists', () => {
    expect(keys(':s :p [ id :o :q 1 ] .')).toEqual([
      `<${EX}o> <${EX}q> "1"^^<${xsd.integer.value}>`,
      `<${EX}s> <${EX}p> <${EX}o>`,
    ]);
  });

  it('allows literals, formulas and collections in any position', () => {
    const statement = Array.getUnsafe(statements('"x" ( 1 2 ) { :a :b :c } .'), 0);
    expect(statement.subject).toEqual(Term.literal('x'));
    expect(Model.isCollection(statement.predicate)).toBe(true);
    expect(Model.isFormula(statement.object)).toBe(true);
  });

  it('parses literals', () => {
    const objects = statements(
      ':s :p 1, -2.5, 1e3, true, "a"@EN, "b"^^:dt, """multi\nline""", \'q\', "x"^^<https://www.w3.org/ns/i18n#ar-eg_rtl> .',
    ).map((statement) => statement.object.key);
    expect(objects).toEqual([
      `"1"^^<${xsd.integer.value}>`,
      `"-2.5"^^<${xsd.decimal.value}>`,
      `"1e3"^^<${xsd.double.value}>`,
      `"true"^^<${xsd.boolean.value}>`,
      '"a"@en',
      `"b"^^<${EX}dt>`,
      '"multi\\nline"',
      '"q"',
      '"x"@ar-eg--rtl',
    ]);
  });

  it.effect('defaults the empty prefix to <#>', () =>
    Effect.gen(function* () {
      const doc = yield* N3.parse(':a :b :c .', { baseIri: 'http://x.org/doc' });
      expect(doc.formula.statements[0]?.subject).toEqual(Term.namedNode('http://x.org/doc#a'));
    }),
  );

  it.effect('resolves relative IRIs against @base and BASE', () =>
    Effect.gen(function* () {
      const doc = yield* N3.parse(
        '@base <http://a.org/x/> . <y> <p> <z> . BASE <q/> <r> <p> <s> .',
      );
      expect(doc.formula.statements.map((statement) => statement.subject.key)).toEqual([
        '<http://a.org/x/y>',
        '<http://a.org/x/q/r>',
      ]);
      expect(doc.baseIri).toEqual(Option.some('http://a.org/x/q/'));
    }),
  );

  it('scopes blank node labels to the document', () => {
    const statement = Array.getUnsafe(statements('_:x :p { _:x :q :r } .'), 0);
    expect(Model.isFormula(statement.object)).toBe(true);
    expect(statement.subject).toEqual(
      Model.isFormula(statement.object) && statement.object.statements[0]?.subject,
    );
  });

  it('maps legacy @forAll / @forSome', () => {
    const [statement] = statements('@forAll :x . @forSome :y . :x :p :y .');
    expect(statement?.subject).toEqual(Term.variable('x'));
    expect(statement?.object._tag).toBe('BlankNode');
  });

  it.effect('rejects IRIs whose escapes encode disallowed characters', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(N3.parse('<a> <b> <c\\u0020d> .'));
      expect(error).toMatchObject({ line: 1, column: 9 });
      expect(error.message).toContain('Invalid escaped character in IRI');
      expect(Exit.isSuccess(yield* Effect.exit(N3.parse('<a> <b> <c\\u0041d> .')))).toBe(true);
    }),
  );

  it.effect('parses deeply nested formulas, lists and blank nodes', () =>
    Effect.gen(function* () {
      const depth = 300;
      const text =
        '<a> <b> ' + '{ <a> <b> '.repeat(depth) + '( [ <p> <o> ] )' + ' }'.repeat(depth) + ' .';
      expect(Exit.isSuccess(yield* Effect.exit(N3.parse(text)))).toBe(true);
    }),
  );

  it.effect('says when formulas, lists or blank nodes are nested too deeply', () =>
    Effect.gen(function* () {
      const depth = 20_000;
      const messages = yield* Effect.forEach(
        [
          ['{ <a> <b> ', ' }'],
          ['( ', ' )'],
          ['[ <b> ', ' ]'],
        ] as const,
        ([open, close]) =>
          Effect.flip(N3.parse(`<a> <b> ${open.repeat(depth)}<c>${close.repeat(depth)} .`)).pipe(
            Effect.map((error) => error.message),
          ),
        { concurrency: 1 },
      );
      expect(messages).toEqual(['Nested too deeply', 'Nested too deeply', 'Nested too deeply']);
    }),
  );

  it.effect('reports syntax errors with positions', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(N3.parse('@prefix : <http://e/> .\n:a :b .'));
      expect(error._tag).toBe('RdfParseError');
      expect(error.line).toBe(2);
      expect(error.column).toBe(7);
      const failed = yield* Effect.forEach(
        [
          '@keywords a .',
          ':a :b :c',
          'nope:a :b :c .',
          ':a :b "unterminated .',
          ':a :b "\\q" .',
          '<a b> <c> <d> .',
          ':a :b :c. .',
          '[ id _:b :p :o ] .',
        ],
        (bad) =>
          Effect.map(Effect.exit(N3.parse(bad)), (exit) => ({ bad, failed: Exit.isFailure(exit) })),
        { concurrency: 1 },
      );
      expect(failed.filter((result) => !result.failed)).toEqual([]);
    }),
  );
});

describe('N3.serializeDocument', () => {
  it.effect('pretty-prints with prefixes, formulas, variables and collections', () =>
    Effect.gen(function* () {
      const doc = parse(
        '{ ?x a :Man ; :age 42 } => { ?x a :Mortal ; :knows [ :name "Bob" ] } . :l :items ( 1 2 ) .',
      );
      const text = N3.serializeDocument(doc);
      expect(text).toBe(
        [
          '@prefix : <http://example.org/> .',
          '',
          '{',
          '    ?x a :Man ;',
          '        :age 42 .',
          '} => {',
          '    ?x a :Mortal ;',
          '        :knows [ :name "Bob" ] .',
          '} .',
          ':l :items ( 1 2 ) .',
          '',
        ].join('\n'),
      );
      const again = yield* N3.parse(text);
      expect(Isomorphism.isomorphic(doc.formula, again.formula)).toBe(true);
    }),
  );

  it.effect('writes single-statement formulas inline and keeps cycles of blank nodes', () =>
    Effect.gen(function* () {
      const doc = parse('{ :a :b :c } :says _:x . _:x :p _:y . _:y :p _:x .');
      const text = N3.serializeDocument(doc);
      expect(text).toContain('{ :a :b :c } :says');
      const again = yield* N3.parse(text);
      expect(Isomorphism.isomorphic(doc.formula, again.formula)).toBe(true);
    }),
  );

  it('serialises formulas built programmatically', () => {
    const formula = Model.formula([
      Model.statement(
        Model.formula([Model.statement(Term.variable('s'), ex('p'), Term.literal('x\ny'))]),
        Vocab.log.implies,
        Model.emptyFormula,
      ),
    ]);
    expect(N3.serializeDocument(formula)).toBe(
      '{\n    ?s <http://example.org/p> """x\ny""" .\n} => {} .\n',
    );
  });
});

describe('Mapping', () => {
  it.effect('maps formulas to blank-node named graphs and back', () =>
    Effect.gen(function* () {
      const doc = parse(':alice :believes { :bob :knows :carol } . :l :p ( :a ( :b ) ) .');
      const dataset = yield* Mapping.toDataset(doc);
      const graphs = Dataset.graphs(dataset).filter(Term.isBlankNode);
      expect(graphs.length).toBe(1);
      expect(Dataset.count(dataset, { graph: Array.getUnsafe(graphs, 0) })).toBe(1);
      const back = yield* Mapping.fromDataset(dataset);
      expect(Isomorphism.isomorphic(back, doc.formula)).toBe(true);
      expect(back.statements.some((statement) => Model.isCollection(statement.object))).toBe(true);
    }),
  );

  it.effect('rejects constructs that are not RDF', () =>
    Effect.gen(function* () {
      yield* Effect.forEach(
        ['{ ?x :p :o } => {:a :b :c} .', '"lit" :p :o .', ':s [] :o .'],
        Effect.fnUntraced(function* (text) {
          const error = yield* Effect.flip(Mapping.toDataset(parse(text)));
          expect(error._tag).toBe('N3UnrepresentableError');
        }),
        { concurrency: 1, discard: true },
      );
      expect(Mapping.isRdfCompatible(parse(':a :b :c .').formula)).toBe(true);
      const named = Dataset.make(Term.quad(ex('a'), ex('b'), ex('c'), ex('g')));
      const error = yield* Effect.flip(Mapping.fromDataset(named));
      expect(error.message).toContain('Named graph');
    }),
  );
});

describe('N3 codec', () => {
  it.effect('parses datasets and fails for non-RDF documents', () =>
    Effect.gen(function* () {
      const result = yield* N3.parser.parse(`${prefix}:a :b { :c :d :e } .`);
      expect(result.dataset.size).toBe(2);
      const error = yield* Effect.flip(N3.parser.parse('{ ?x :p :o } => { ?x :q :o } .'));
      expect(error._tag).toBe('RdfParseError');
      expect(error.message).toContain('Variable');
    }),
  );

  it.effect('serialises datasets with nested formulas', () =>
    Effect.gen(function* () {
      const blankNode = Term.blankNode('g');
      const dataset = Dataset.make(
        Term.quad(ex('alice'), ex('says'), blankNode),
        Term.quad(ex('bob'), ex('knows'), ex('carol'), blankNode),
      );
      const text = yield* N3.serialize(dataset, { prefixes: PrefixMap.make({ '': EX }) });
      expect(text).toBe(
        '@prefix : <http://example.org/> .\n\n:alice :says { :bob :knows :carol } .\n',
      );
      const back = yield* N3.parser.parse(text);
      expect(CoreIsomorphism.isomorphic(back.dataset, dataset)).toBe(true);
    }),
  );

  it('provides a Schema codec', () => {
    const dataset = Schema.decodeSync(N3.codec.schema)(`${prefix}:a :b "c" .`);
    expect(dataset.size).toBe(1);
    expect(N3.format.mediaType).toBe('text/n3');
  });
});

describe('Isomorphism', () => {
  it('relabels blank nodes and variables, including inside formulas', () => {
    const firstFormula = parse('{ ?x :p _:b } => { ?x :q _:b } . _:c :r ( 1 _:c ) .').formula;
    const secondFormula = parse('{ ?y :p _:z } => { ?y :q _:z } . _:d :r ( 1 _:d ) .').formula;
    const thirdFormula = parse('{ ?y :p _:z } => { ?w :q _:z } . _:d :r ( 1 _:d ) .').formula;
    expect(Isomorphism.isomorphic(firstFormula, secondFormula)).toBe(true);
    expect(Isomorphism.isomorphic(firstFormula, thirdFormula)).toBe(false);
  });

  it('compares collections with explicit RDF lists', () => {
    const firstFormula = parse(':s :p ( 1 2 ) .').formula;
    const secondFormula = parse(
      `:s :p _:l1 . _:l1 <${rdf.first.value}> 1 ; <${rdf.rest.value}> _:l2 . _:l2 <${rdf.first.value}> 2 ; <${rdf.rest.value}> <${rdf.nil.value}> .`,
    ).formula;
    expect(Isomorphism.isomorphic(firstFormula, secondFormula)).toBe(true);
  });
});

describe('Reasoner', () => {
  it.effect('applies rules to a fixpoint, chaining rules', () =>
    Effect.gen(function* () {
      const infinite = parse(`
        :socrates a :Man .
        { ?x a :Man } => { ?x a :Mortal } .
        { ?x a :Mortal } => { ?x :parent [ a :Mortal ] } .
      `);
      const error = yield* Effect.flip(Reasoner.reason(infinite, { maxRounds: 5 }));
      expect(error.message).toContain('No fixpoint');
      const finite = parse(`
        :socrates a :Man .
        { ?x a :Man } => { ?x a :Mortal } .
        { ?x a :Mortal } => { ?x :fate :death ; :has [ a :Soul ] } .
      `);
      const { inferred, rounds } = yield* Reasoner.reason(finite);
      expect(rounds).toBe(3);
      expect(
        Isomorphism.isomorphic(
          inferred,
          parse(':socrates a :Mortal ; :fate :death ; :has [ a :Soul ] .').formula,
        ),
      ).toBe(true);
    }),
  );

  it.effect('evaluates builtins and derived rules', () =>
    Effect.gen(function* () {
      const doc = parse(`
        @prefix math: <http://www.w3.org/2000/10/swap/math#> .
        @prefix string: <http://www.w3.org/2000/10/swap/string#> .
        @prefix list: <http://www.w3.org/2000/10/swap/list#> .
        :a :cm 180 ; :name "Ann" .
        { ?p :cm ?cm . (?cm 100) math:quotient ?m . ?m math:greaterThan 1.5 } => { ?p :tall true ; :m ?m } .
        { ?p :name ?n . ("Hello, " ?n) string:concatenation ?g } => { ?p :greeting ?g } .
        { (1 2 3) list:member ?x . ?x math:notLessThan 3 } => { :big :item ?x } .
        { :a :tall true } => { { ?y :cm ?c } => { ?y :measured true } } .
      `);
      const { inferred } = yield* Reasoner.reason(doc);
      const inferredKeys = inferred.statements.map((statement) => statement.key);
      expect(inferredKeys).toContain(`<${EX}a> <${EX}m> "1.8"^^<${xsd.decimal.value}>`);
      expect(inferredKeys).toContain(`<${EX}a> <${EX}greeting> "Hello, Ann"`);
      expect(inferredKeys).toContain(`<${EX}big> <${EX}item> "3"^^<${xsd.integer.value}>`);
      expect(inferredKeys).toContain(`<${EX}a> <${EX}measured> "true"^^<${xsd.boolean.value}>`);
    }),
  );

  it.effect('reports inconsistencies', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(Reasoner.reason(parse(':a a :B . { ?x a :B } => false .')));
      expect(error._tag).toBe('N3ReasonerError');
    }),
  );

  it('answers queries', () => {
    const doc = parse(':a :knows :b . :b :knows :c .');
    const answers = Reasoner.query(doc.formula, parse('?x :knows [ :knows ?z ] .').formula);
    expect(answers.map((answer) => [answer.get('x')?.key, answer.get('z')?.key])).toEqual([
      [`<${EX}a>`, `<${EX}c>`],
    ]);
  });
});

const exIri = (line: string) => Term.namedNode(`http://example.org/${line}`);

describe('Model JSON codecs', () => {
  it('round-trips N3 terms through Schema.toCodecJson', () => {
    const inner = Model.formula([
      Model.statement(
        Term.variable('x'),
        exIri('p'),
        Model.collection([Term.literal('a', 'en'), Term.blankNode('b')]),
      ),
      Model.statement(Term.literal('lit'), exIri('q'), Model.emptyFormula),
    ]);
    const term = Model.collection([inner, exIri('s'), Model.collection([])]);
    const codec = Schema.toCodecJson(Model.N3TermSchema);
    const json = Schema.encodeSync(codec)(term);
    const text = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))(json);
    expect(Schema.decodeSync(Schema.fromJsonString(Schema.Unknown))(text)).toStrictEqual(json);
    expect(json).toMatchObject({
      type: 'collection',
      items: [{ type: 'formula' }, { type: 'uri' }, { type: 'collection', items: [] }],
    });
    expect(Equal.equals(Schema.decodeSync(codec)(json), term)).toBe(true);
    const statement = Model.statement(exIri('s'), exIri('p'), inner);
    const sCodec = Schema.toCodecJson(Model.StatementSchema);
    expect(
      Equal.equals(Schema.decodeSync(sCodec)(Schema.encodeSync(sCodec)(statement)), statement),
    ).toBe(true);
  });
});

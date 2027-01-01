import { assert, describe, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import { Document, RifXml } from '@thomasfosterau/effect-rdf/rif';
import { all, atom, call, equal, exists, list, local, typed } from './support/rules.ts';

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RIF = 'http://www.w3.org/2007/rif#';

const ONE = `<Const type="${XSD}integer">1</Const>`;
const named = (name: string) => `<Const type="${RIF}iri">urn:${name}</Const>`;
const applied = (name: string, ...args: ReadonlyArray<string>) =>
  `<op>${named(name)}</op><args ordered="yes">${args.join('')}</args>`;
const written = (name: string, ...args: ReadonlyArray<string>) =>
  `<Atom>${applied(name, ...args)}</Atom>`;
const sentences = (...rules: ReadonlyArray<string>) =>
  `<Document xmlns="${RIF}"><payload><Group>${rules
    .map((text) => `<sentence>${text}</sentence>`)
    .join('')}</Group></payload></Document>`;

describe('documents', () => {
  it.effect('have rules, whose groups and annotations are left out', () =>
    Effect.gen(function* () {
      const document = yield* RifXml.parse(
        sentences(
          `<Group>
            <id>${named('group')}</id>
            <behavior><ConflictResolution>urn:any</ConflictResolution></behavior>
            <sentence>${written('p', `<Const type="${RIF}local">a</Const>`)}</sentence>
          </Group>`,
          `<Forall>
            <meta><Frame><object>${ONE}</object></Frame></meta>
            <declare><Var>x</Var></declare><declare><Var> y </Var></declare>
            <formula><Implies>
              <if><And>
                <formula>${written('p', '<Var>x</Var>')}</formula>
                <formula><Exists>
                  <declare><Var>z</Var></declare><formula>${written('p', '<Var>z</Var>')}</formula>
                </Exists></formula>
                <formula><Equal>
                  <left><Var>y</Var></left>
                  <right><List><items ordered="yes">${ONE}<List/></items></List></right>
                </Equal></formula>
              </And></if>
              <then>${written('q', '<Var>x</Var>', '<Var>y</Var>')}</then>
            </Implies></formula>
          </Forall>`,
        ),
      );
      assert.deepStrictEqual(
        document,
        Document.make([
          Document.fact(atom('p', local('a'))),
          {
            head: [atom('q', '?x', '?y')],
            body: all(
              atom('p', '?x'),
              exists('z', atom('p', '?z')),
              equal('?y', list(typed(1), list())),
            ),
          },
        ]),
      );
    }),
  );

  it.effect('import others, by IRIs relative to their own', () =>
    Effect.gen(function* () {
      const { imports } = yield* RifXml.parse(
        `<Document xmlns="${RIF}">
          <directive><Import><location>rules.rif</location></Import></directive>
          <directive><Import>
            <location>data</location><profile>http://www.w3.org/ns/entailment/RDF</profile>
          </Import></directive>
        </Document>`,
        { baseIri: 'http://example.org/a/b.rif' },
      );
      assert.deepStrictEqual(imports, [
        { location: 'http://example.org/a/rules.rif' },
        {
          location: 'http://example.org/a/data',
          profile: 'http://www.w3.org/ns/entailment/RDF',
        },
      ]);
    }),
  );

  it.effect('can have several conclusions in a rule, and call built-ins in them', () =>
    Effect.gen(function* () {
      const add = 'http://www.w3.org/2007/rif-builtin-function#numeric-add';
      const { rules } = yield* RifXml.parse(
        sentences(`<Implies>
          <if>${written('p')}</if>
          <then><And>
            <formula>${written('q')}</formula>
            <formula><Atom><op>${named('r')}</op><args ordered="yes">
              <External><content><Expr>
                <op><Const type="${RIF}iri">${add}</Const></op><args ordered="yes">${ONE}${ONE}</args>
              </Expr></content></External>
            </args></Atom></formula>
          </And></then>
        </Implies>`),
      );
      assert.deepStrictEqual(rules, [
        {
          head: [atom('q'), atom('r', call('numeric-add', typed(1), typed(1)))],
          body: atom('p'),
        },
      ]);
    }),
  );
});

describe('constants', () => {
  const termOf = (type: string, text: string) =>
    Effect.map(
      RifXml.parseFormula(
        `<Atom xmlns="${RIF}"><op>${named('p')}</op><args ordered="yes"><Const type="${type}">${text}</Const></args></Atom>`,
      ),
      (formula) => {
        assert(Document.Formula.$is('Atom')(formula));
        const [argument] = formula.args;
        assert(argument !== undefined && Document.Expression.$is('Constant')(argument));
        return argument.term.key;
      },
    );
  const PLAIN = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#PlainLiteral';

  it.effect('of rdf:PlainLiteral are strings, with or without a language', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* termOf(PLAIN, 'a@b@en'), '"a@b"@en');
      assert.strictEqual(yield* termOf(PLAIN, 'a@b@'), '"a@b"');
      assert.strictEqual((yield* Effect.flip(termOf(PLAIN, 'a')))._tag, 'RdfParseError');
    }),
  );

  it.effect.each<readonly [string, string, string]>([
    ['a literal that is not in its datatype', `${XSD}integer`, 'one'],
    [
      'XML that is not well formed',
      'http://www.w3.org/1999/02/22-rdf-syntax-ns#XMLLiteral',
      '&lt;a>',
    ],
    ['a relative IRI without a base', `${RIF}iri`, 'a'],
  ])('can not be %s', ([, type, text]) =>
    Effect.gen(function* () {
      assert.strictEqual((yield* Effect.flip(termOf(type, text)))._tag, 'RdfParseError');
    }),
  );
});

describe('what is rejected', () => {
  const variable = '<Var>x</Var>';
  it.effect.each<readonly [string, string]>([
    ['a variable that is not declared', sentences(written('p', variable))],
    [
      'an equation as a conclusion',
      sentences(`<Equal><left>${ONE}</left><right>${ONE}</right></Equal>`),
    ],
    [
      'a function that is not external',
      sentences(written('p', `<Expr>${applied('f', ONE)}</Expr>`)),
    ],
    [
      'a list with a variable',
      sentences(
        `<Forall><declare>${variable}</declare><formula>${written(
          'p',
          `<List><items ordered="yes">${variable}</items></List>`,
        )}</formula></Forall>`,
      ),
    ],
    [
      'a subclass formula',
      sentences(`<Subclass><sub>${ONE}</sub><super>${ONE}</super></Subclass>`),
    ],
    ['stray text', sentences('p')],
    ['another root', `<Group xmlns="${RIF}"/>`],
    ['another namespace', '<Document/>'],
    ['broken XML', `<Document xmlns="${RIF}">`],
  ])('%s', ([, text]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(RifXml.parse(text));
      assert.strictEqual(error._tag, 'RdfParseError');
      assert.strictEqual(error.format, 'rif');
    }),
  );

  it.effect('says where', () =>
    Effect.gen(function* () {
      const { column, line } = yield* Effect.flip(
        RifXml.parse(`<Document xmlns="${RIF}">\n  <wrong/>\n</Document>`),
      );
      assert.deepStrictEqual([line, column], [2, 3]);
    }),
  );
});

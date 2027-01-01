/** The examples in docs/rif.md, type-checked and run. Keep the two in step. */
import { assert, describe, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import { Combination, Loader, Reasoner, RifXml } from '@thomasfosterau/effect-rdf/rif';
import { Engine, Results, Store } from '@thomasfosterau/effect-rdf/sparql';
import { RifStore } from '@thomasfosterau/effect-rdf/sparql/rif';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';
import { lines } from './support/rules.ts';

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

describe('docs/rif.md', () => {
  it.effect('reasons', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(lines(yield* reason(rules, family)), [
        '<http://example.org/ann> <http://example.org/uncle> <http://example.org/cat> .',
      ]);
    }),
  );

  it.effect('queries', () =>
    Effect.gen(function* () {
      const { bindings } = yield* query(rules, family);
      assert.deepStrictEqual(
        bindings.map(({ map }) => map.get('uncle')?.key),
        ['<http://example.org/cat>'],
      );
    }),
  );
});

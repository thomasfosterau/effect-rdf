import { assert, describe, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import { Term } from '@thomasfosterau/effect-rdf';
import { Document, Loader } from '@thomasfosterau/effect-rdf/rif';
import { Engine, Results, Store } from '@thomasfosterau/effect-rdf/sparql';
import { RifStore } from '@thomasfosterau/effect-rdf/sparql/rif';
import { TriG } from '@thomasfosterau/effect-rdf/turtle';
import { frame, list, local, rule } from '../../rif/support/rules.ts';

const PREFIXES = `
  PREFIX : <urn:>
  PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
  PREFIX rif: <http://www.w3.org/2007/rif#>
  PREFIX ent: <http://www.w3.org/ns/entailment/>
`;

const uncles = Document.make([
  rule(frame('?x', 'uncle', '?z'), frame('?x', 'parent', '?y'), frame('?y', 'brother', '?z')),
]);
const unsafe = Document.make([rule(frame('?x', 'p', 'a'))]);

const engineOf = (trig: string, options?: RifStore.Options) =>
  Effect.gen(function* () {
    const { dataset } = yield* TriG.parse(PREFIXES + trig);
    const store = yield* RifStore.make(yield* Store.makeMemory(dataset), options);

    return Engine.make(store);
  }).pipe(
    Effect.provideService(
      Loader.Loader,
      Loader.make({ documents: { 'urn:uncles': uncles, 'urn:unsafe': unsafe } }),
    ),
  );

const rows = (engine: Engine.SparqlEngineShape, query: string) =>
  Effect.gen(function* () {
    const { variables, bindings } = yield* Results.collect(yield* engine.select(PREFIXES + query));

    return Array.sort(
      bindings.map(({ map }) =>
        variables
          .map((name) =>
            Option.match(Option.fromUndefinedOr(map.get(name)), {
              onNone: () => '-',
              onSome: (term) =>
                Term.isBlankNode(term) ? '_:' : term.key.replace(/^<.*[#:]|>$/g, ''),
            }),
          )
          .join(' '),
      ),
      Order.String,
    );
  });

const FAMILY = ':ann :parent :bob . :bob :brother :cat .';
const USES = ':uncles rif:usedWithProfile ent:Simple .';

describe('queries', () => {
  it.effect('see what a graph and the rules it names entail', () =>
    Effect.gen(function* () {
      const engine = yield* engineOf(FAMILY + USES);
      assert.deepStrictEqual(yield* rows(engine, 'SELECT ?x ?y { ?x :uncle ?y }'), ['ann cat']);
      assert.deepStrictEqual(
        yield* rows(engine, 'SELECT ?y { ?x :uncle ?y FILTER NOT EXISTS { ?y :brother [] } }'),
        ['cat'],
      );
    }),
  );

  it.effect('follow paths over what is inferred', () =>
    Effect.gen(function* () {
      const engine = yield* engineOf(`${FAMILY} :cat :parent :eve . :eve :brother :fox . ${USES}`);
      assert.deepStrictEqual(yield* rows(engine, 'SELECT ?y { :ann :uncle+ ?y }'), ['cat', 'fox']);
      assert.deepStrictEqual(yield* rows(engine, 'SELECT ?x { ?x ^:uncle|:none :ann }'), ['cat']);
    }),
  );

  it.effect('do not see which rules those are', () =>
    Effect.gen(function* () {
      const engine = yield* engineOf(FAMILY + USES);
      assert.deepStrictEqual(yield* rows(engine, 'SELECT ?s { ?s rif:usedWithProfile ?o }'), []);
      assert.deepStrictEqual(yield* rows(engine, 'SELECT ?p { ?s ?p ?o }'), [
        'brother',
        'parent',
        'uncle',
      ]);
    }),
  );

  it.effect('interpret the graph under the profile', () =>
    Effect.gen(function* () {
      const engine = yield* engineOf(
        `${FAMILY} :uncles rif:usedWithProfile ent:RDFS . :uncle rdfs:subPropertyOf :relative .`,
      );
      assert.deepStrictEqual(yield* rows(engine, 'SELECT ?y { :ann :relative ?y }'), ['cat']);
    }),
  );

  it.effect('use the rules of each graph for it alone, and those of the store for all', () =>
    Effect.gen(function* () {
      const data = `GRAPH :g { ${FAMILY} ${USES} } GRAPH :h { ${FAMILY} }`;
      const query = 'SELECT ?g { GRAPH ?g { :ann :uncle ?y } }';
      assert.deepStrictEqual(yield* rows(yield* engineOf(data), query), ['g']);
      assert.deepStrictEqual(yield* rows(yield* engineOf(data, { documents: [uncles] }), query), [
        'g',
        'h',
      ]);
    }),
  );

  it.effect('find local constants and lists as blank nodes, and joins over them', () =>
    Effect.gen(function* () {
      const document = Document.make([
        Document.fact(frame('a', 'p', local('x')), frame(local('x'), 'q', list('b', 'c'))),
      ]);
      const engine = yield* engineOf('', { documents: [document] });
      assert.deepStrictEqual(yield* rows(engine, 'SELECT * { :a :p ?x }'), ['_:']);
      assert.deepStrictEqual(yield* rows(engine, 'SELECT ?y { :a :p/:q ( :b ?y ) }'), ['c']);
    }),
  );

  it.effect('see changes made through the store', () =>
    Effect.gen(function* () {
      const engine = yield* engineOf(FAMILY + USES);
      const query = 'SELECT ?y { :ann :uncle ?y }';
      assert.deepStrictEqual(yield* rows(engine, query), ['cat']);
      yield* engine.update(`${PREFIXES} INSERT DATA { :bob :brother :dan }`);
      assert.deepStrictEqual(yield* rows(engine, query), ['cat', 'dan']);
      yield* engine.update(`${PREFIXES} DELETE DATA { ${USES} }`);
      assert.deepStrictEqual(yield* rows(engine, query), []);
    }),
  );

  it.effect.each<readonly [string, string]>([
    ['can not be loaded', ':nowhere rif:usedWithProfile ent:Simple .'],
    ['are rejected', ':unsafe rif:usedWithProfile ent:Simple .'],
    ['come with a profile that is not supported', ':uncles rif:usedWithProfile ent:OWL-Direct .'],
    ['are named wrongly', ':uncles rif:usedWithProfile "Simple" .'],
  ])('fail when the rules %s', ([, turtle]) =>
    Effect.gen(function* () {
      const engine = yield* engineOf(turtle);
      const error = yield* Effect.flip(rows(engine, 'SELECT * { ?s ?p ?o }'));
      assert.match(error.message, /RIF entailment/);
    }),
  );
});

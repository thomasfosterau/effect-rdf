import { it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Config from 'effect/Config';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { describe, expect } from 'vite-plus/test';
import { Isomorphism, type Serialization } from '@thomasfosterau/effect-rdf';
import { JsonLd } from '@thomasfosterau/effect-rdf/jsonld';
import { N3 } from '@thomasfosterau/effect-rdf/n3';
import { NQuads } from '@thomasfosterau/effect-rdf/ntriples';
import { Rdfa } from '@thomasfosterau/effect-rdf/rdfa';
import { RdfXml } from '@thomasfosterau/effect-rdf/rdfxml';
import { Combination, Reasoner, RifXml } from '@thomasfosterau/effect-rdf/rif';
import { ShapeMap, ShExC } from '@thomasfosterau/effect-rdf/shex';
import { Generator, Parser } from '@thomasfosterau/effect-rdf/sparql';
import { Microdata } from '@thomasfosterau/effect-rdf/structured';
import { TriG } from '@thomasfosterau/effect-rdf/turtle';
import { mutate } from './utils/mutate.ts';

/** Inputs per parser; set `FUZZ_RUNS` for a longer run. */
const fuzzRuns = Config.Int('FUZZ_RUNS').pipe(Config.withDefault(400));

/** Far above what 20,000 characters take, far below exponential time. */
const SLOW_MS = 3000;

type Samples = Array.NonEmptyReadonlyArray<string>;

/**
 * Runs `check` on seeded mutations of `samples` and fails with the seeds it returns `false` for
 * or takes too long on. A defect fails the test by itself.
 */
const fuzz = <E>(samples: Samples, check: (text: string) => Effect.Effect<boolean, E>) =>
  Effect.gen(function* () {
    const seeds = Array.range(1, yield* fuzzRuns);
    const failing = yield* Effect.filter(seeds, (seed) =>
      Effect.suspend(() => {
        const start = performance.now();
        // A typed failure is a right answer to a broken document.
        return Effect.orElseSucceed(check(mutate(samples, seed)), () => true).pipe(
          Effect.map((ok) => !ok || performance.now() - start > SLOW_MS),
        );
      }),
    );
    expect(failing).toEqual([]);
  });

const options = { baseIri: 'http://example.org/base' };

/** Isomorphism is costly on many blank nodes, so only small results are compared. */
const readsBack = (codec: Serialization.Codec) => (text: string) =>
  Effect.gen(function* () {
    const { dataset, prefixes } = yield* codec.parse(text, options);
    if (dataset.size > 40) return true;
    const written = yield* codec.serialize(dataset, { prefixes });
    const again = yield* Effect.orDie(codec.parse(written, options));

    return Isomorphism.isomorphic(dataset, again.dataset);
  });

const TRIG: Samples = [
  `@prefix : <http://e/> .\nPREFIX x: <y>\n:a :b "c"@en , 'd'^^:t ; a :T , 1 , -2.5 , 3e4 , true .\n[] :p ( 1 [ :q """l"o\\u0041\n""" ] ) .\n:a :b <<( :a :b :c )>> .\n:a :b :c ~ :r {| :s :t |} .\nGRAPH :g { :a :b :c . :d :e "f" }\n_:g { [] :p () }`,
];
const NQUADS: Samples = [
  '<http://a> <http://b> "c\\n\\u00e9"@en <http://g> .\n_:b1 <http://b> <<( <http://a> <http://b> _:c )>> . # x\n<http://a> <http://b> "1"^^<http://d> .\n',
];
const NOTATION3: Samples = [
  '@prefix : <#> . { ?x :p ?y } => { ?y :q ?x } . :a!:b^:c = "d" . @forAll :z . :a has :b of :c . :l :m ( 1 2 ) . {} <= {} .',
];
const RDF_XML: Samples = [
  `<?xml version="1.0"?><!-- c --><!DOCTYPE r [<!ENTITY x "http://e/">]><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:e="http://e/"><rdf:Description rdf:about="&x;a" e:t="v"><e:p rdf:resource="#z"/><e:q xml:lang="en">t</e:q><e:c rdf:parseType="Collection"><e:T rdf:ID="i"/></e:c><e:l rdf:parseType="Literal"><b xmlns="u">x</b></e:l><rdf:li>a</rdf:li></rdf:Description></rdf:RDF>`,
];
const JSON_LD: Samples = [
  '{"@context":{"@vocab":"http://e/","n":{"@id":"http://n","@type":"@id","@container":"@list"},"i":{"@reverse":"r"}},"@id":"a","@type":["T"],"n":["x","y"],"i":{"@id":"z"},"v":{"@value":1.5,"@type":"d"},"j":{"@type":"@json","@value":{"b":[1]}}}',
];
const HTML: Samples = [
  '<html prefix="e: http://e/" lang="en"><head><base href="http://b/"><title property="dc:title">T</title></head><body vocab="http://schema.org/" typeof="Person" resource="#me"><a rel="e:knows" href="x">y</a><p inlist="" property="e:l">1</p><div itemscope itemtype="http://schema.org/P" itemref="q"><span itemprop="a b">x</span></div><p id="q" itemprop="r">s</p></body></html>',
];
const QUERIES: Samples = [
  'PREFIX : <http://e/> SELECT DISTINCT ?a (COUNT(DISTINCT *) AS ?n) WHERE { ?a :p/^:q*|!(:r|^a)+ ?b ; :s [ :t ( 1 2 ) ] . OPTIONAL { ?b ?c "x"@en } FILTER(?a > 3 && !BOUND(?b) || REGEX(STR(?a), "^a", "i")) MINUS { ?z a :T } BIND(IF(?a = 1, "y", 2.5e0) AS ?q) VALUES (?v ?w) { (1 UNDEF) } } GROUP BY ?a HAVING (SUM(?x) > 1) ORDER BY DESC(?a) LIMIT 10 OFFSET 5',
  'CONSTRUCT { <<( ?s ?p ?o )>> ?a ?b } WHERE { ?s ?p ?o ~ ?r {| ?q ?z |} FILTER NOT EXISTS { ?s a ?t } }',
];
const SHEXC: Samples = [
  'PREFIX : <http://e/> PREFIX xsd: <http://www.w3.org/2001/XMLSchema#> start=@:S\n:S CLOSED EXTRA :p { :p xsd:string {2,5} ; ( :q [ "a"@en~ 1 <x>~ ] | ^:r @:T * ) + ; :n /^a\\/b$/i MINLENGTH 3 %:act{ code %} } AND NOT BNODE\n:T { :a . ? }',
];
const RIF: Samples = [
  `<!DOCTYPE Document [<!ENTITY r "http://www.w3.org/2007/rif#"><!ENTITY x "http://www.w3.org/2001/XMLSchema#">]><Document xmlns="&r;"><payload><Group><sentence><Atom><op><Const type="&r;iri">urn:p</Const></op><args ordered="yes"><Const type="&x;integer">1</Const></args></Atom></sentence><sentence><Forall><declare><Var>x</Var></declare><formula><Implies><if><And><formula><Atom><op><Const type="&r;iri">urn:p</Const></op><args ordered="yes"><Var>x</Var></args></Atom></formula><formula><External><content><Atom><op><Const type="&r;iri">http://www.w3.org/2007/rif-builtin-predicate#numeric-less-than</Const></op><args ordered="yes"><Var>x</Var><Const type="&x;integer">9</Const></args></Atom></content></External></formula></And></if><then><Frame><object><Const type="&r;local">a</Const></object><slot ordered="yes"><Const type="&r;iri">urn:q</Const><External><content><Expr><op><Const type="&r;iri">http://www.w3.org/2007/rif-builtin-function#numeric-add</Const></op><args ordered="yes"><Var>x</Var><Const type="&x;integer">1</Const></args></Expr></content></External></slot></Frame></then></Implies></formula></Forall></sentence></Group></payload></Document>`,
];
const SHAPE_MAPS: Samples = ['<http://a>@<S>,{FOCUS <http://t> _}@START,_:b@!<T>,"x"@en@<U>'];

describe('mutated documents', () => {
  it.effect('TriG', () => fuzz(TRIG, readsBack(TriG.codec)));
  it.effect('N-Quads', () => fuzz(NQUADS, readsBack(NQuads.codec)));
  it.effect('RDF/XML', () => fuzz(RDF_XML, readsBack(RdfXml.codec)));
  it.effect('JSON-LD', () => fuzz(JSON_LD, readsBack(JsonLd.codec)));
  it.effect('Notation3', () => fuzz(NOTATION3, (text) => Effect.as(N3.parse(text, options), true)));
  it.effect('RDFa', () => fuzz(HTML, (text) => Effect.as(Rdfa.parse(text, options), true)));
  it.effect('Microdata', () =>
    fuzz(HTML, (text) => Effect.as(Microdata.parse(text, options), true)),
  );
  it.effect('ShExC', () => fuzz(SHEXC, (text) => Effect.as(ShExC.parse(text, options), true)));
  it.effect('RIF, whose rules run or are rejected', () =>
    fuzz(RIF, (text) =>
      Effect.gen(function* () {
        const combination = yield* Combination.make([yield* RifXml.parse(text, options)]);
        yield* Reasoner.make(combination, { maxSteps: 10_000 });

        return true;
      }),
    ),
  );
  it.effect('shape maps', () => fuzz(SHAPE_MAPS, (text) => Effect.as(ShapeMap.parse(text), true)));
  it.effect('SPARQL queries print and parse to the same text', () =>
    fuzz(QUERIES, (text) =>
      Effect.gen(function* () {
        const printed = Generator.print(yield* Parser.parseQuery(text));
        const again = yield* Effect.orDie(Parser.parseQuery(printed));

        return Generator.print(again) === printed;
      }),
    ),
  );
});

describe('prefixes named as Object.prototype members', () => {
  it('are undeclared until the query declares them', () => {
    const query = 'SELECT * { ?s toString:a constructor:b }';
    expect(Result.isFailure(Parser.parseQueryResult(query))).toBe(true);
    const declared = `PREFIX toString: <http://t/> PREFIX constructor: <http://c/> ${query}`;
    expect(Result.isSuccess(Parser.parseQueryResult(declared))).toBe(true);
  });
  it.effect('are undeclared in RDFa', () =>
    Effect.gen(function* () {
      const { dataset } = yield* Rdfa.parse('<p property="constructor:a">x</p>', options);
      expect(Array.map(Array.fromIterable(dataset), (quad) => quad.predicate.value)).toEqual([
        'constructor:a',
      ]);
    }),
  );
});

import { describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Schema from 'effect/Schema';
import {
  Dataset,
  Namespace,
  PrefixMap,
  RdfJs,
  Rdfs,
  Reification,
  Serialization,
  Term,
  Vocab,
} from '../src/index.ts';

const ex = Namespace.make('http://example.org/');
const { rdf, rdfs } = Vocab;

describe('Namespace', () => {
  it('builds typed vocabularies', () => {
    const foaf = Namespace.vocabulary('http://xmlns.com/foaf/0.1/', ['name', 'knows']);
    const name: Term.NamedNode<'http://xmlns.com/foaf/0.1/name'> = foaf.name;
    expect(name.value).toBe('http://xmlns.com/foaf/0.1/name');
    expect(foaf.localName(foaf.knows)).toEqual(Option.some('knows'));
    expect(foaf.localName('urn:x')).toEqual(Option.none());
    expect(ex('x')).toBe(ex('x'));
  });
});

describe('PrefixMap', () => {
  it('expands and compacts', () => {
    const pm = PrefixMap.set(PrefixMap.common, 'ex', 'http://example.org/');
    expect(Option.map(PrefixMap.expand(pm, 'ex:a'), (namedNode) => namedNode.value)).toEqual(
      Option.some('http://example.org/a'),
    );
    expect(PrefixMap.compact(pm, rdf.type)).toEqual(Option.some(['rdf', 'type']));
    expect(Option.isNone(PrefixMap.compact(pm, 'http://example.org/a/b'))).toBe(true);
  });
});

describe('Rdfs', () => {
  it('types the subjects of a property that is its own domain', () => {
    const closed = Rdfs.closure(
      Dataset.make(Term.quad(ex('p'), rdfs.domain, ex('p')), Term.quad(ex('a'), ex('p'), ex('b'))),
    );
    expect(Dataset.has(closed, Term.quad(ex('a'), rdf.type, ex('p')))).toBe(true);
  });
  it('computes the RDFS closure', () => {
    const ds = Dataset.make(
      Term.quad(ex('Dog'), rdfs.subClassOf, ex('Mammal')),
      Term.quad(ex('Mammal'), rdfs.subClassOf, ex('Animal')),
      Term.quad(ex('hasOwner'), rdfs.domain, ex('Pet')),
      Term.quad(ex('hasOwner'), rdfs.subPropertyOf, ex('related')),
      Term.quad(ex('rex'), rdf.type, ex('Dog')),
      Term.quad(ex('rex'), ex('hasOwner'), ex('alice')),
    );
    const closed = Rdfs.closure(ds);
    expect(Dataset.has(closed, Term.quad(ex('rex'), rdf.type, ex('Animal')))).toBe(true);
    expect(Dataset.has(closed, Term.quad(ex('rex'), rdf.type, ex('Pet')))).toBe(true);
    expect(Dataset.has(closed, Term.quad(ex('rex'), ex('related'), ex('alice')))).toBe(true);
    expect(Dataset.has(closed, Term.quad(ex('Dog'), rdfs.subClassOf, ex('Animal')))).toBe(true);
    expect(Rdfs.isInstanceOf(ds, ex('rex'), ex('Animal'))).toBe(true);
    expect(Rdfs.instancesOf(ds, ex('Mammal'))).toEqual([ex('rex')]);
  });
});

describe('Reification', () => {
  it('annotates and reads annotations', () => {
    const triple = Term.triple(ex('s'), ex('p'), ex('o'));
    const ds = Dataset.fromIterable(Reification.annotate(triple, [[ex('source'), ex('doc')]]));
    expect(Reification.annotations(ds, triple)).toEqual([[ex('source'), ex('doc')]]);
    const classic = Reification.toStandardReification(ds);
    expect(Dataset.some(classic, (quad) => quad.object._tag === 'Triple')).toBe(false);
    expect(Dataset.count(classic, { predicate: rdf.subject })).toBe(1);
  });
});

describe('RdfJs', () => {
  it('round-trips', () => {
    const quad = Term.quad(
      ex('s'),
      ex('p'),
      Term.triple(ex('a'), ex('b'), Term.literal('c', 'en')),
      ex('g'),
    );
    expect(RdfJs.fromQuad(RdfJs.toQuad(quad)).key).toBe(quad.key);
  });
});

describe('Serialization', () => {
  it('negotiates media types', () => {
    const available = ['text/turtle', 'application/n-triples', 'application/ld+json'];
    expect(
      Serialization.negotiate(Option.some('application/ld+json;q=0.5, text/turtle'), available),
    ).toEqual(Option.some('text/turtle'));
    expect(Serialization.negotiate(Option.some('application/*'), available)).toEqual(
      Option.some('application/n-triples'),
    );
    expect(Serialization.negotiate(Option.some('image/png'), available)).toEqual(Option.none());
    expect(Serialization.negotiate(Option.none(), available)).toEqual(Option.some('text/turtle'));
  });

  it('honours q=0 exclusions and the most specific range (RFC 9110)', () => {
    expect(
      Serialization.negotiate(Option.some('text/turtle;q=0, */*'), [
        'text/turtle',
        'application/n-triples',
      ]),
    ).toEqual(Option.some('application/n-triples'));
    expect(
      Serialization.negotiate(Option.some('text/*;q=0.1, text/csv;q=0'), [
        'text/csv',
        'text/tab-separated-values',
      ]),
    ).toEqual(Option.some('text/tab-separated-values'));
    // A specific range overrides a wildcard's quality in either direction.
    expect(
      Serialization.negotiate(Option.some('*/*;q=0.1, application/n-triples'), [
        'text/turtle',
        'application/n-triples',
      ]),
    ).toEqual(Option.some('application/n-triples'));
    expect(Serialization.negotiate(Option.some('*/*;q=0'), ['text/turtle'])).toEqual(Option.none());
    expect(Serialization.negotiate(Option.some('TEXT/Turtle;Q=0, */*'), ['text/turtle'])).toEqual(
      Option.none(),
    );
    // Out-of-range q-values are clamped; ties keep header order.
    expect(
      Serialization.negotiate(Option.some('text/turtle;q=5, application/n-triples'), [
        'application/n-triples',
        'text/turtle',
      ]),
    ).toEqual(Option.some('text/turtle'));
    expect(Serialization.parseAccept('a/b;q=0, c/d;q=2')).toEqual([
      { mediaType: 'c/d', q: 1 },
      { mediaType: 'a/b', q: 0 },
    ]);
  });

  it.effect('builds schemas from parsers and serializers', () =>
    Effect.gen(function* () {
      const format = Serialization.makeFormat({
        name: 'Lines',
        mediaType: 'text/x-lines',
        extensions: ['lines'],
        datasets: false,
      });
      const parser = Serialization.makeParser({
        format,
        parse: (input) =>
          input.includes('!')
            ? Effect.fail(
                new Serialization.RdfParseError({ format: 'Lines', message: 'bang', line: 1 }),
              )
            : Effect.succeed({
                dataset: Dataset.fromIterable(
                  input
                    .split('\n')
                    .filter((part) => part !== '')
                    .map((part) => Term.quad(ex(part), rdf.type, ex('Line'))),
                ),
                prefixes: PrefixMap.empty,
                baseIri: Option.none(),
              }),
      });
      const serializer = Serialization.makeSerializer({
        format,
        serialize: (quads) =>
          Effect.succeed(
            globalThis.Array.from(quads, (quad) =>
              Term.isNamedNode(quad.subject) ? quad.subject.value.slice(19) : '',
            ).join('\n'),
          ),
      });
      const codec = Serialization.makeCodec(parser, serializer);
      const ds = yield* Schema.decodeEffect(codec.schema)('a\nb');
      expect(ds.size).toBe(2);
      expect(
        Array.sort((yield* Schema.encodeEffect(codec.schema)(ds)).split('\n'), Order.String),
      ).toEqual(['a', 'b']);
      const failure = yield* Effect.flip(Schema.decodeEffect(codec.schema)('a!'));
      expect(String(failure)).toContain('bang');
    }),
  );
});

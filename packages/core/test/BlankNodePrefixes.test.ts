import { describe, expect, it } from '@effect/vitest';
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as R from 'effect/Record';
import * as Str from 'effect/String';
import { Dataset, Serialization, Term } from '@thomasfosterau/effect-rdf';
import { JsonLd } from '@thomasfosterau/effect-rdf/jsonld';
import { N3 } from '@thomasfosterau/effect-rdf/n3';
import { NTriples } from '@thomasfosterau/effect-rdf/ntriples';
import { RdfXml } from '@thomasfosterau/effect-rdf/rdfxml';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';
import * as Stream from 'effect/Stream';

const blankLabels = (dataset: Dataset.Dataset): ReadonlyArray<string> =>
  Arr.sort(
    Arr.map(
      Arr.filter(
        Arr.flatMap([...dataset], (q) => [q.subject, q.object]),
        Term.isBlankNode,
      ),
      (b) => b.value,
    ),
    Str.Order,
  );

const parsers = {
  turtle: Effect.map(Turtle.parse('[] <urn:p> [] .'), (r) => r.dataset),
  ntriples: Effect.map(NTriples.parse('_:a <urn:p> _:b .\n'), (r) => r.dataset),
  n3: Effect.map(N3.parseDataset('[] <urn:p> [] .'), (r) => r.dataset),
  rdfxml: Effect.map(
    RdfXml.parse(
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description><p xmlns="urn:" rdf:nodeID="x"/></rdf:Description></rdf:RDF>',
    ),
    (r) => r.dataset,
  ),
  jsonld: Effect.map(JsonLd.parse('{"urn:p": {"urn:q": "x"}}'), (r) => r.dataset),
  turtleStream: Effect.map(
    Stream.runCollect(Turtle.parseStream(Stream.make('[] <urn:p> [] .'))),
    Dataset.fromIterable,
  ),
};

const seeded = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.provideService(
    effect,
    Serialization.BlankNodePrefixes,
    Serialization.makeBlankNodePrefixes(),
  );

describe('Serialization.BlankNodePrefixes', () => {
  Arr.forEach(R.toEntries(parsers), ([name, parse]) => {
    it.effect(`${name} labels come from the provided generator`, () =>
      Effect.gen(function* () {
        yield* parse; // advances the process-wide counter
        const first = blankLabels(yield* seeded(parse));
        const second = blankLabels(yield* seeded(parse));
        expect(first.length).toBeGreaterThan(0);
        expect(first).toEqual(second);
        expect(first.every((label) => label.startsWith('b0_'))).toBe(true);
      }),
    );
  });

  it.effect('an explicit blankNodePrefix wins', () =>
    Effect.gen(function* () {
      const { dataset } = yield* Turtle.parse('[] <urn:p> <urn:o> .', {
        blankNodePrefix: 'mine_',
      }).pipe(
        Effect.provideService(
          Serialization.BlankNodePrefixes,
          Serialization.makeBlankNodePrefixes(),
        ),
      );
      expect(blankLabels(dataset).every((label) => label.startsWith('mine_'))).toBe(true);
    }),
  );
});

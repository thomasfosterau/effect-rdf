/**
 * `Vocabulary.publish`: the RDFS published for a fixture ontology is checked
 * in as `fixtures/vocabulary.ttl`, which a deliberate change to it rewrites.
 */
import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { readFileSync } from 'node:fs';
import {
  Correspondence,
  FieldRole,
  Ontology,
  Relationship,
  Type,
} from '@thomasfosterau/effect-domain';
import { PrefixMap, Resource, Term } from '@thomasfosterau/effect-rdf';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';
import * as RdfEncoding from '../src/RdfEncoding.ts';
import * as Vocabulary from '../src/Vocabulary.ts';

const ns = 'https://example.org/ns#';

const Agent = Type.make('Agent', {
  fields: {
    name: Resource.property(Term.namedNode('https://schema.org/name'), Schema.String),
    password: FieldRole.sensitive(Schema.optionalKey(Schema.String)),
  },
  correspondences: [Correspondence.equivalent('http://xmlns.com/foaf/0.1/Agent')],
});
const Person = Type.make('Person', {
  supertypes: [Agent],
  fields: {
    birthYear: Schema.optionalKey(
      Schema.Int.pipe(
        Correspondence.annotate(
          Correspondence.narrower('http://www.wikidata.org/prop/direct/P569'),
        ),
      ),
    ),
    summary: Schema.optionalKey(Schema.String),
  },
  correspondences: [
    Correspondence.narrower('https://schema.org/Person'),
    Correspondence.close('http://www.wikidata.org/entity/Q5'),
  ],
});
const Event = Type.make('Event', {
  fields: {
    title: Schema.String.pipe(
      Correspondence.annotate(Correspondence.equivalent('https://schema.org/name')),
    ),
    // Declared by Person too, so it has no domain.
    summary: Schema.optionalKey(Schema.String),
    organiser: Relationship.one('Agent'),
    speakers: Relationship.many('Person', { inverse: 'talks' }),
  },
  correspondences: [Correspondence.equivalent('https://schema.org/Event')],
});
const encoding = RdfEncoding.make(Ontology.make([Agent, Person, Event]), {
  vocabulary: ns,
  base: 'https://example.org/id/',
});

const prefixes = PrefixMap.merge(
  PrefixMap.common,
  PrefixMap.make({
    ns,
    schema: 'https://schema.org/',
    foaf: 'http://xmlns.com/foaf/0.1/',
    skos: 'http://www.w3.org/2004/02/skos/core#',
    wd: 'http://www.wikidata.org/entity/',
    wdt: 'http://www.wikidata.org/prop/direct/',
  }),
);

describe('Vocabulary.publish', () => {
  it.effect('publishes the fixture ontology as RDFS with its correspondences', () =>
    Effect.gen(function* () {
      const turtle = yield* Turtle.serialize(Vocabulary.publish(encoding), { prefixes });
      expect(turtle).toBe(
        readFileSync(new URL('fixtures/vocabulary.ttl', import.meta.url), 'utf8'),
      );
    }),
  );

  it.effect('parses back to the same vocabulary', () =>
    Effect.gen(function* () {
      const published = Vocabulary.publish(encoding);
      const { dataset } = yield* Turtle.parse(yield* Turtle.serialize(published, { prefixes }));
      expect(dataset.size).toBe(published.size);
    }),
  );
});

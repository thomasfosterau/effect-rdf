/**
 * `RdfEncoding`: instances to quads and back, through Turtle and JSON-LD.
 */
import { describe, expect, it } from '@effect/vitest';
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Schema from 'effect/Schema';
import {
  Correspondence,
  FieldRole,
  Ontology,
  OpenStatement,
  Relationship,
  Type,
} from '@thomasfosterau/effect-domain';
import { Dataset, Resource, Term } from '@thomasfosterau/effect-rdf';
import { JsonLd } from '@thomasfosterau/effect-rdf/jsonld';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';
import { rdf } from '@thomasfosterau/effect-rdf/Vocab';
import * as RdfEncoding from '../src/RdfEncoding.ts';

const ns = 'https://example.org/ns#';
const base = 'https://example.org/id/';
const schemaOrg = (local: string) => `https://schema.org/${local}`;
const node = (iri: string) => Term.namedNode(iri);

const Agent = Type.make('Agent', {
  fields: {
    name: Resource.property(node(schemaOrg('name')), Schema.String),
    password: FieldRole.sensitive(Schema.optionalKey(Schema.String)),
  },
  correspondences: [Correspondence.equivalent('http://xmlns.com/foaf/0.1/Agent')],
});
const Person = Type.make('Person', {
  supertypes: [Agent],
  fields: { birthYear: Schema.optionalKey(Schema.Int) },
  correspondences: [
    Correspondence.narrower(schemaOrg('Person')),
    Correspondence.close('http://www.wikidata.org/entity/Q5'),
  ],
});
const Event = Type.make('Event', {
  fields: {
    title: Schema.String,
    attendance: Schema.Finite,
    open: Schema.Boolean,
    tags: Schema.Array(Schema.String),
    venue: Schema.optionalKey(
      Schema.Struct({ city: Schema.String, rooms: Schema.Array(Schema.Int) }),
    ),
    organiser: Relationship.one('Agent'),
    speakers: Relationship.many('Person', { inverse: 'talks' }),
  },
  correspondences: [Correspondence.equivalent(schemaOrg('Event'))],
});
const ontology = Ontology.make([Agent, Person, Event]);
const encoding = RdfEncoding.make(ontology, { vocabulary: ns, base });

const wikidataBorn = OpenStatement.make(
  'http://www.wikidata.org/prop/direct/P569',
  OpenStatement.literal('1815-12-10', { datatype: 'http://www.w3.org/2001/XMLSchema#date' }),
);
const assertedHuman = OpenStatement.make(
  OpenStatement.rdfType,
  OpenStatement.reference('http://www.wikidata.org/entity/Q5'),
);
const nickname = OpenStatement.make(
  'http://xmlns.com/foaf/0.1/nick',
  OpenStatement.literal('Ada', { language: 'en' }),
);

const ada = Type.of(Person, { name: 'Ada Lovelace', birthYear: 1815 }, [
  wikidataBorn,
  assertedHuman,
  nickname,
]);
const launch = Type.of(Event, {
  title: 'Launch',
  attendance: 12.5,
  open: true,
  tags: ['b', 'a'],
  venue: { city: 'Melbourne', rooms: [3, 1] },
  organiser: 'ada lovelace',
  speakers: ['ada lovelace', 'charles'],
});

const encodeAll = Effect.map(
  Effect.all([encoding.encode('ada lovelace', ada), encoding.encode('launch', launch)], {
    concurrency: 1,
  }),
  (quads) => Dataset.fromIterable(Arr.flatten(quads)),
);

const sortedStatements = (statements: OpenStatement.Statements) =>
  Arr.sortWith(statements, (statement) => statement.property, Order.String);

describe('RdfEncoding.encode', () => {
  it.effect('types an instance with its own class and the classes its type corresponds to', () =>
    Effect.gen(function* () {
      const dataset = Dataset.fromIterable(yield* encoding.encode('ada lovelace', ada));
      const types = Dataset.objectsOf(dataset, encoding.subject('ada lovelace'), rdf.type);
      expect(
        Arr.sort(
          Arr.map(types, (t) => t.toString()),
          Order.String,
        ),
      ).toEqual([
        // The asserted class is an open statement.
        '<http://www.wikidata.org/entity/Q5>',
        '<http://xmlns.com/foaf/0.1/Agent>',
        `<${ns}Person>`,
        `<${schemaOrg('Person')}>`,
      ]);
    }),
  );

  it.effect('uses a Resource.property predicate and leaves sensitive fields out', () =>
    Effect.gen(function* () {
      const quads = yield* encoding.encode(
        'grace',
        Type.of(Agent, { name: 'Grace', password: 'secret' }),
      );
      expect(Arr.map(quads, (q) => q.predicate.value)).toEqual([
        rdf.type.value,
        rdf.type.value,
        schemaOrg('name'),
      ]);
      expect(encoding.predicateOf(Agent, 'name')).toEqual(Option.some(node(schemaOrg('name'))));
      expect(encoding.predicateOf(Agent, 'password')).toEqual(Option.none());
    }),
  );

  it.effect('writes relationships as subject IRIs and values by their encoded type', () =>
    Effect.gen(function* () {
      const dataset = Dataset.fromIterable(yield* encoding.encode('launch', launch));
      const subject = encoding.subject('launch');
      const objects = (field: string) => Dataset.objectsOf(dataset, subject, node(`${ns}${field}`));
      expect(objects('organiser')).toEqual([node(`${base}ada%20lovelace`)]);
      expect(objects('speakers')).toHaveLength(2);
      expect(objects('attendance')).toEqual([
        Term.literal('12.5', node('http://www.w3.org/2001/XMLSchema#double')),
      ]);
      expect(objects('open')).toEqual([
        Term.literal('true', node('http://www.w3.org/2001/XMLSchema#boolean')),
      ]);
      expect(objects('venue')).toEqual([
        Term.literal('{"city":"Melbourne","rooms":[3,1]}', rdf.JSON),
      ]);
    }),
  );

  it.effect('fails for a field value its schema rejects', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        encoding.encode('launch', Type.patch(launch, { attendance: Number.NaN })),
      );
      expect(error._tag).toBe('RdfEncodingError');
    }),
  );
});

describe('RdfEncoding.decode', () => {
  const expected = [
    {
      id: 'ada lovelace',
      instance: {
        type: 'Person',
        fields: { name: 'Ada Lovelace', birthYear: 1815 },
        statements: sortedStatements([wikidataBorn, assertedHuman, nickname]),
      },
    },
    {
      id: 'launch',
      instance: {
        type: 'Event',
        // Array fields come back in term order.
        fields: { ...launch.fields, tags: ['a', 'b'], speakers: ['ada lovelace', 'charles'] },
        statements: [],
      },
    },
  ];
  const decodeSorted = (dataset: Dataset.Dataset) =>
    Effect.map(encoding.decodeAll(dataset), (decoded) =>
      Arr.map(decoded, ({ id, instance }) => ({
        id,
        instance: { ...instance, statements: sortedStatements(instance.statements) },
      })),
    );

  it.effect('round-trips through Turtle', () =>
    Effect.gen(function* () {
      const turtle = yield* Turtle.serialize(yield* encodeAll);
      const { dataset } = yield* Turtle.parse(turtle);
      expect(yield* decodeSorted(dataset)).toEqual(expected);
    }),
  );

  it.effect('round-trips through JSON-LD', () =>
    Effect.gen(function* () {
      const jsonld = yield* JsonLd.serialize(yield* encodeAll);
      const { dataset } = yield* JsonLd.parse(jsonld);
      expect(yield* decodeSorted(dataset)).toEqual(expected);
    }),
  );

  it.effect('takes the most specific type and ignores supertype classes', () =>
    Effect.gen(function* () {
      const subject = encoding.subject('ada lovelace');
      const dataset = Dataset.add(
        yield* encodeAll,
        Term.quad(subject, rdf.type, encoding.classOf(Agent)),
      );
      const decoded = yield* encoding.decode(dataset, subject);
      expect(decoded.instance.type).toBe('Person');
      expect(decoded.instance.statements).not.toContainEqual(
        OpenStatement.make(OpenStatement.rdfType, OpenStatement.reference(`${ns}Agent`)),
      );
    }),
  );

  it.effect('fails for a subject with no type of the ontology, or two unrelated ones', () =>
    Effect.gen(function* () {
      const subject = encoding.subject('x');
      const untyped = Dataset.make(Term.quad(subject, node(schemaOrg('name')), Term.literal('X')));
      expect((yield* Effect.flip(encoding.decode(untyped, subject))).message).toContain('no type');
      const twoTypes = Dataset.make(
        Term.quad(subject, rdf.type, encoding.classOf(Person)),
        Term.quad(subject, rdf.type, encoding.classOf(Event)),
      );
      expect((yield* Effect.flip(encoding.decode(twoTypes, subject))).message).toContain(
        'most specific',
      );
    }),
  );

  it.effect('fails for two values of a single-valued field and a target outside the base', () =>
    Effect.gen(function* () {
      const subject = encoding.subject('grace');
      const twoNames = Dataset.make(
        Term.quad(subject, rdf.type, encoding.classOf(Agent)),
        Term.quad(subject, node(schemaOrg('name')), Term.literal('Grace')),
        Term.quad(subject, node(schemaOrg('name')), Term.literal('Amazing Grace')),
      );
      expect((yield* Effect.flip(encoding.decode(twoNames, subject))).message).toContain(
        '2 values',
      );
      const dataset = Dataset.fromIterable(
        Arr.map(yield* encoding.encode('launch', launch), (quad) =>
          quad.predicate.value === `${ns}organiser`
            ? Term.quad(quad.subject, quad.predicate, node('https://elsewhere.example/ada'))
            : quad,
        ),
      );
      const error = yield* Effect.flip(encoding.decode(dataset, encoding.subject('launch')));
      expect(error.message).toContain('not under the base');
    }),
  );

  it('names instances under the base', () => {
    expect(encoding.idOf(encoding.subject('a/b c'))).toEqual(Option.some('a/b c'));
    expect(encoding.idOf(node('https://elsewhere.example/a'))).toEqual(Option.none());
  });
});

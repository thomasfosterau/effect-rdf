/**
 * `RdfEncoding`: instances to quads and back, through Turtle and JSON-LD, and
 * the Wikidata-style import in `fixtures/wikidata.ttl`.
 */
import { describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { readFileSync } from 'node:fs';
import {
  Correspondence,
  FieldRole,
  Locale,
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
  (quads) => Dataset.fromIterable(Array.flatten(quads)),
);

const lines = (dataset: Dataset.Dataset) =>
  Array.map(Dataset.toSortedArray(dataset), (quad) => quad.toString());

const sortedStatements = (statements: OpenStatement.Statements) =>
  Array.sortWith(statements, (statement) => statement.property, Order.String);

describe('RdfEncoding.encode', () => {
  it.effect(
    "types an instance with its own and its supertypes' classes and their correspondences",
    () =>
      Effect.gen(function* () {
        const dataset = Dataset.fromIterable(yield* encoding.encode('ada lovelace', ada));
        const types = Dataset.objectsOf(dataset, encoding.subject('ada lovelace'), rdf.type);
        expect(
          Array.sort(
            Array.map(types, (type) => type.toString()),
            Order.String,
          ),
        ).toEqual([
          // The asserted class is an open statement.
          '<http://www.wikidata.org/entity/Q5>',
          '<http://xmlns.com/foaf/0.1/Agent>',
          `<${ns}Agent>`,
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
      expect(Array.map(quads, (quad) => quad.predicate.value)).toEqual([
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
      Array.map(decoded, ({ id, instance }) => ({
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

  it.effect('takes the most specific type, and holds the supertype classes it writes', () =>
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
        Array.map(yield* encoding.encode('launch', launch), (quad) =>
          quad.predicate.value === `${ns}organiser`
            ? Term.quad(quad.subject, quad.predicate, node('https://elsewhere.example/ada'))
            : quad,
        ),
      );
      const error = yield* Effect.flip(encoding.decode(dataset, encoding.subject('launch')));
      expect(error.message).toContain('not under the base');
    }),
  );

  it.effect('keeps a value its field would write as another term as an open statement', () =>
    Effect.gen(function* () {
      const subject = encoding.subject('grace');
      const born = Term.literal('1906', node('http://www.w3.org/2001/XMLSchema#gYear'));
      const dataset = Dataset.make(
        Term.quad(subject, rdf.type, encoding.classOf(Person)),
        Term.quad(subject, node(schemaOrg('name')), Term.literal('Grace Hopper')),
        Term.quad(subject, node(schemaOrg('name')), Term.literal('Grace Hopper', 'en')),
        Term.quad(subject, node(`${ns}birthYear`), born),
      );
      const { instance } = yield* encoding.decode(dataset, subject);
      expect(instance.fields).toEqual({ name: 'Grace Hopper' });
      expect(instance.statements).toEqual([
        OpenStatement.make(
          `${ns}birthYear`,
          OpenStatement.literal('1906', { datatype: born.datatype.value }),
        ),
        OpenStatement.make(
          schemaOrg('name'),
          OpenStatement.literal('Grace Hopper', { language: 'en' }),
        ),
      ]);
    }),
  );

  it.effect('takes a type from a class it is equivalent to', () =>
    Effect.gen(function* () {
      const subject = encoding.subject('grace');
      const dataset = Dataset.make(
        Term.quad(subject, rdf.type, node('http://xmlns.com/foaf/0.1/Agent')),
        Term.quad(subject, node(schemaOrg('name')), Term.literal('Grace')),
      );
      expect(yield* encoding.decodeAll(dataset)).toEqual([
        { id: 'grace', instance: { type: 'Agent', fields: { name: 'Grace' }, statements: [] } },
      ]);
    }),
  );

  it.effect('reads only the default graph', () =>
    Effect.gen(function* () {
      const subject = encoding.subject('grace');
      const graph = node('https://example.org/graph');
      const dataset = Dataset.make(
        Term.quad(subject, rdf.type, encoding.classOf(Agent), graph),
        Term.quad(subject, node(schemaOrg('name')), Term.literal('Grace'), graph),
      );
      const { instances, rest } = yield* encoding.importAll(dataset);
      expect(instances).toEqual([]);
      expect(lines(rest)).toEqual(lines(dataset));
    }),
  );

  it('names instances under the base', () => {
    expect(encoding.idOf(encoding.subject('a/b c'))).toEqual(Option.some('a/b c'));
    expect(encoding.idOf(node('https://elsewhere.example/a'))).toEqual(Option.none());
  });
});

describe('RdfEncoding.importAll', () => {
  const wikidata = RdfEncoding.make(ontology, {
    vocabulary: ns,
    base: 'http://www.wikidata.org/entity/',
  });
  const fixture = Effect.map(
    Turtle.parse(readFileSync(new URL('fixtures/wikidata.ttl', import.meta.url), 'utf8')),
    ({ dataset }) => dataset,
  );
  const reencode = (
    instances: ReadonlyArray<RdfEncoding.Decoded<(typeof ontology.types)[number]>>,
  ) =>
    Effect.map(
      Effect.forEach(instances, ({ id, instance }) => wikidata.encode(id, instance), {
        concurrency: 1,
      }),
      (quads) => Dataset.fromIterable(Array.flatten(quads)),
    );

  it.effect('imports a Wikidata-style dataset with no triple lost', () =>
    Effect.gen(function* () {
      const dataset = yield* fixture;
      const { instances, rest } = yield* wikidata.importAll(dataset);
      expect(
        Array.map(instances, ({ id, instance }) => [id, instance.type, instance.fields]),
      ).toEqual([
        [
          'Q46896',
          'Event',
          {
            title: 'Analytical Engine lecture',
            attendance: 120,
            open: true,
            tags: ['computing', 'history'],
            organiser: 'Q7259',
            speakers: ['Q7259'],
          },
        ],
        ['Q7259', 'Person', { name: 'Ada Lovelace' }],
      ]);
      // The asserted class is an open statement, never the instance type.
      expect(OpenStatement.assertedClasses(instances[1]?.instance.statements ?? [])).toEqual([
        'http://www.wikidata.org/entity/Q5',
      ]);
      // A subject outside the ontology, a blank-node value and a directional string.
      expect(lines(rest)).toEqual([
        expect.stringMatching(
          /^_:\S+ <http:\/\/www\.w3\.org\/2000\/01\/rdf-schema#label> "William King-Noel"@en \.$/,
        ),
        '<http://www.wikidata.org/entity/Q5> <http://www.w3.org/2000/01/rdf-schema#label> "human"@en .',
        '<http://www.wikidata.org/entity/Q7259> <http://www.w3.org/2000/01/rdf-schema#label> "أدا لافلايس"@ar--rtl .',
        expect.stringMatching(
          /^<http:\/\/www\.wikidata\.org\/entity\/Q7259> <http:\/\/www\.wikidata\.org\/prop\/direct\/P26> _:\S+ \.$/,
        ),
      ]);
      const exported = Dataset.union(yield* reencode(instances), rest);
      expect(Dataset.isSubset(dataset, exported)).toBe(true);
      // All the export adds is the classes an import left implicit.
      expect(lines(Dataset.difference(exported, dataset))).toEqual([
        `<http://www.wikidata.org/entity/Q46896> <${rdf.type.value}> <${ns}Event> .`,
        `<http://www.wikidata.org/entity/Q7259> <${rdf.type.value}> <http://xmlns.com/foaf/0.1/Agent> .`,
        `<http://www.wikidata.org/entity/Q7259> <${rdf.type.value}> <${ns}Agent> .`,
        `<http://www.wikidata.org/entity/Q7259> <${rdf.type.value}> <${schemaOrg('Person')}> .`,
      ]);
    }),
  );

  it.effect('reads its own export back as the same instances', () =>
    Effect.gen(function* () {
      const { instances, rest } = yield* wikidata.importAll(yield* fixture);
      const again = yield* wikidata.importAll(Dataset.union(yield* reencode(instances), rest));
      expect(again.instances).toEqual(instances);
      expect(lines(again.rest)).toEqual(lines(rest));
    }),
  );
});

const facetFields = (localisation?: Locale.Localisation) =>
  localisation === undefined
    ? undefined
    : {
        base: localisation.base,
        facets: Record.map(localisation.facets, (facet) => facet.fields),
      };

describe('localised fields', () => {
  const Note = Type.make('Note', {
    fields: {
      title: FieldRole.translatable(Schema.String),
      summary: FieldRole.translatable(Schema.optionalKey(Schema.String)),
      body: FieldRole.translatable(Schema.optionalKey(Schema.Struct({ text: Schema.String }))),
      words: Schema.Int,
    },
  });
  const notes = RdfEncoding.make(Ontology.make([Note]), {
    vocabulary: ns,
    base,
    baseLocale: 'en-GB',
  });
  const enGB = Locale.Tag.make('en-GB');
  const fr = Locale.Tag.make('fr');
  const deCH = Locale.Tag.make('de-CH');
  const translated = { from: enGB, method: 'human' } as const;
  const writeNote = Effect.fn('writeNote')(function* () {
    const written = yield* Locale.patch(
      Note,
      Type.of(Note, { title: 'Colour', summary: 'A note', words: 3 }),
      enGB,
      {},
    );
    const french = yield* Locale.patch(
      Note,
      written,
      fr,
      { title: 'Couleur', summary: 'Une note' },
      translated,
    );
    return yield* Locale.patch(Note, french, deCH, { title: 'Farbe' }, translated);
  });
  const note = writeNote();
  it.effect('writes each locale as a language-tagged literal', () =>
    Effect.gen(function* () {
      const quads = yield* notes.encode('n1', yield* note);
      expect(
        Array.sort(
          Array.filterMap(quads, (quad) =>
            quad.predicate.value.endsWith('title') || quad.predicate.value.endsWith('summary')
              ? Result.succeed(quad.object.toString())
              : Result.failVoid,
          ),
          Order.String,
        ),
      ).toEqual([
        '"A note"@en-gb',
        '"Colour"@en-gb',
        '"Couleur"@fr',
        '"Farbe"@de-ch',
        '"Une note"@fr',
      ]);
    }),
  );

  it.effect('round-trips several locales through Turtle and JSON-LD', () =>
    Effect.gen(function* () {
      const written = yield* note;
      const dataset = Dataset.fromIterable(yield* notes.encode('n1', written));
      const viaTurtle = (yield* Turtle.parse(yield* Turtle.serialize(dataset))).dataset;
      const viaJsonLd = (yield* JsonLd.parse(yield* JsonLd.serialize(dataset))).dataset;
      const decoded = yield* Effect.forEach(
        [viaTurtle, viaJsonLd],
        (read) => notes.decode(read, notes.subject('n1')),
        { concurrency: 1 },
      );
      expect(
        Array.map(decoded, ({ instance }) => ({
          fields: instance.fields,
          statements: instance.statements,
          localisation: facetFields(instance.localisation),
        })),
      ).toEqual(
        Array.replicate(
          {
            fields: written.fields,
            statements: [],
            localisation: facetFields(written.localisation),
          },
          2,
        ),
      );
    }),
  );

  it.effect('takes the first complete locale as the base without a preferred one', () =>
    Effect.gen(function* () {
      const dataset = Dataset.fromIterable(yield* notes.encode('n1', yield* note));
      const plain = RdfEncoding.make(Ontology.make([Note]), { vocabulary: ns, base });
      const { instance } = yield* plain.decode(dataset, plain.subject('n1'));
      expect(instance.localisation?.base).toBe('de-CH');
      expect(instance.fields).toEqual({ title: 'Farbe', words: 3 });
      expect(Array.sort(Record.keys(instance.localisation?.facets ?? {}), Order.String)).toEqual([
        'en-GB',
        'fr',
      ]);
    }),
  );

  it.effect('keeps an untagged value as the declared field, and tags then as open statements', () =>
    Effect.gen(function* () {
      const subject = notes.subject('n2');
      const title = node(`${ns}title`);
      const dataset = Dataset.fromIterable([
        Term.quad(subject, rdf.type, notes.classOf(Note)),
        Term.quad(subject, title, Term.literal('Plain')),
        Term.quad(subject, title, Term.literal('Simple', 'fr')),
        Term.quad(
          subject,
          node(`${ns}words`),
          Term.literal('1', Term.namedNode('http://www.w3.org/2001/XMLSchema#integer')),
        ),
      ]);
      const { instance } = yield* notes.decode(dataset, subject);
      expect(instance.fields).toEqual({ title: 'Plain', words: 1 });
      expect(instance.localisation).toBeUndefined();
      expect(instance.statements).toEqual([
        OpenStatement.make(title.value, OpenStatement.literal('Simple', { language: 'fr' })),
      ]);
    }),
  );

  it.effect('fails for two values of a field in one locale', () =>
    Effect.gen(function* () {
      const subject = notes.subject('n3');
      const title = node(`${ns}title`);
      const dataset = Dataset.fromIterable([
        Term.quad(subject, rdf.type, notes.classOf(Note)),
        Term.quad(subject, title, Term.literal('One', 'fr')),
        Term.quad(subject, title, Term.literal('Two', 'fr')),
      ]);
      const error = yield* Effect.flip(notes.decode(dataset, subject));
      expect(error.message).toContain('title has more than one value in fr');
    }),
  );

  it.effect('fails to write a translated value that is not plain text', () =>
    Effect.gen(function* () {
      const written = yield* note;
      const withBody = yield* Locale.patch(
        Note,
        written,
        fr,
        { body: { text: 'Corps' } },
        translated,
      );
      const error = yield* Effect.flip(notes.encode('n1', withBody));
      expect(error.message).toContain('body in fr is not plain text');
    }),
  );
});

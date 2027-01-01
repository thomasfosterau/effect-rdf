/**
 * Tests that representative queries are executed entirely in SQL (the root
 * of the algebra is translated into one statement), that untranslatable
 * parts fall back to the engine, and the PostgreSQL SQL generation.
 */
import { assert, describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Stream from 'effect/Stream';
import * as Array from 'effect/Array';
import * as Order from 'effect/Order';
import { Namespace, Term, Xsd } from '@thomasfosterau/effect-rdf';
import * as Engine from '@thomasfosterau/effect-rdf/sparql/Engine';
import * as Parser from '@thomasfosterau/effect-rdf/sparql/Parser';
import * as Translate from '@thomasfosterau/effect-rdf/sparql/Translate';
import * as Dialect from '../../../src/sparql/sql/Dialect.ts';
import * as SqlStore from '../../../src/sparql/sql/SqlStore.ts';
import { layerSqlite } from './support/sqlite.ts';
import * as Translation from '../../../src/sparql/sql/Translation.ts';
import { withLayer } from '../support/layer.ts';

const ex = Namespace.make('http://example.org/');

const data = [
  Term.quad(ex('alice'), ex('name'), Term.literal('Alice')),
  Term.quad(ex('alice'), ex('age'), Xsd.integer(30)),
  Term.quad(ex('alice'), ex('knows'), ex('bob')),
  Term.quad(ex('bob'), ex('name'), Term.literal('Bob', 'en')),
  Term.quad(ex('bob'), ex('age'), Xsd.integer(25)),
  Term.quad(ex('bob'), ex('knows'), ex('carol')),
  Term.quad(ex('carol'), ex('name'), Term.literal('Carol')),
  Term.quad(ex('carol'), ex('age'), Xsd.decimal('41.5')),
  Term.quad(ex('dave'), ex('name'), Term.literal('Dave'), ex('g1')),
  Term.quad(ex('dave'), ex('knows'), ex('alice'), ex('g1')),
];

const PREFIX = 'PREFIX ex: <http://example.org/> PREFIX xsd: <http://www.w3.org/2001/XMLSchema#> ';

/** Runs a query and returns the solutions (as strings) and the store's events. */
const run = (query: string, quads: ReadonlyArray<Term.Quad> = data) => {
  const events: Array<SqlStore.QueryEvent> = [];
  return Effect.gen(function* () {
    const store = yield* SqlStore.SqlStore;
    yield* store.insert(quads);
    events.length = 0;
    const engine = Engine.make(store);
    const result = yield* engine.query(PREFIX + query);
    const rows = Predicate.isTagged(result, 'Select')
      ? Array.sort(
          (yield* Stream.runCollect(result.bindings)).map((bindings) => bindings.toString()),
          Order.String,
        )
      : Predicate.isTagged(result, 'Ask')
        ? [String(result.value)]
        : [];

    return { rows, events };
  }).pipe(
    withLayer(
      layerSqlite({ filename: ':memory:', onQuery: (queryEvent) => events.push(queryEvent) }),
    ),
  );
};

const executedSql = (events: ReadonlyArray<SqlStore.QueryEvent>): string => {
  const first = events[0];
  assert(
    first?._tag === 'Executed',
    `Not executed in SQL: ${first?._tag === 'Declined' ? first.reason : 'no event'}`,
  );
  return first.sql;
};

describe('SQL execution', () => {
  const cases: ReadonlyArray<readonly [string, string, ReadonlyArray<string | RegExp>]> = [
    ['a BGP', 'SELECT ?p ?n WHERE { ?p ex:knows ?q . ?q ex:name ?n }', ['JOIN rdf_quads']],
    [
      'OPTIONAL with a filter',
      'SELECT * WHERE { ?p ex:name ?n OPTIONAL { ?p ex:age ?a FILTER(?a > 26) } }',
      [/LEFT JOIN \(SELECT .*\) s\d+ ON .*num/],
    ],
    [
      'UNION',
      'SELECT ?x WHERE { { ?x ex:knows ex:bob } UNION { ?x ex:name "Carol" } }',
      ['UNION ALL'],
    ],
    ['MINUS', 'SELECT ?p WHERE { ?p ex:name ?n MINUS { ?p ex:age ?a } }', ['NOT EXISTS']],
    [
      'FILTER NOT EXISTS',
      'SELECT ?p WHERE { ?p ex:name ?n FILTER NOT EXISTS { ?p ex:knows ?q } }',
      ['NOT EXISTS'],
    ],
    ['GRAPH ?g', 'SELECT ?g ?s WHERE { GRAPH ?g { ?s ex:knows ?o } }', ['g <> 0']],
    [
      'VALUES and BIND',
      'SELECT ?p ?x WHERE { VALUES ?p { ex:alice ex:zed } ?p ex:name ?n BIND(?n AS ?x) }',
      ['VALUES'],
    ],
    [
      'GROUP BY with COUNT',
      'SELECT ?p (COUNT(?q) AS ?c) WHERE { ?p ex:knows ?q } GROUP BY ?p HAVING (COUNT(?q) >= 1)',
      ['GROUP BY', 'COUNT('],
    ],
    [
      'DISTINCT and LIMIT',
      'SELECT DISTINCT ?p WHERE { ?p ?x ?y } LIMIT 2 OFFSET 1',
      ['DISTINCT', 'LIMIT 2 OFFSET 1'],
    ],
    [
      'string functions',
      'SELECT ?p WHERE { ?p ex:name ?n FILTER(STRSTARTS(?n, "A") || LANGMATCHES(LANG(?n), "en")) }',
      ['substr', 'lower('],
    ],
    ['triple terms', 'SELECT ?s WHERE { ?s ex:p <<( ex:a ex:b ?o )>> }', ['kind = 4']],
    [
      'a repeated path from a node',
      'SELECT ?p WHERE { ex:alice ex:knows+ ?q . ?q ex:name ?p }',
      ['WITH RECURSIVE', 'JOIN rdf_quads'],
    ],
    ['a repeated path between variables', 'SELECT * WHERE { ?p (ex:knows|^ex:knows)* ?q }', ['OR']],
    [
      'the top counts',
      'SELECT ?q (COUNT(?p) AS ?c) WHERE { ?p ex:knows ?q } GROUP BY ?q ORDER BY DESC(?c) LIMIT 1',
      [/^SELECT [^(]* FROM \(.*ORDER BY .* DESC LIMIT 1$/],
    ],
    ['ASK', 'ASK { ?p ex:age ?a FILTER(?a = 25) }', ['num']],
  ];

  cases.forEach(([name, query, patterns]) => {
    it.effect(`runs ${name} as one SQL statement`, () =>
      Effect.gen(function* () {
        const { events } = yield* run(query);
        const sql = executedSql(events);
        // A string is a substring of the SQL; a RegExp matches it.
        patterns.forEach((pattern) => expect(sql).toMatch(pattern));
        // The root was translated: no other node was offered.
        expect(events.length).toBe(1);
      }),
    );
  });

  it.effect('computes the right answers in SQL', () =>
    Effect.gen(function* () {
      const optional = yield* run(
        'SELECT ?n ?a WHERE { ?p ex:name ?n OPTIONAL { ?p ex:age ?a FILTER(?a > 26) } }',
      );
      expect(optional.rows).toEqual([
        '{ ?n → "Alice", ?a → "30"^^<http://www.w3.org/2001/XMLSchema#integer> }',
        '{ ?n → "Bob"@en }',
        '{ ?n → "Carol", ?a → "41.5"^^<http://www.w3.org/2001/XMLSchema#decimal> }',
      ]);
      const count = yield* run('SELECT (COUNT(*) AS ?c) WHERE { ?s ex:knows ?o }');
      expect(count.rows).toEqual(['{ ?c → "2"^^<http://www.w3.org/2001/XMLSchema#integer> }']);
      const graphs = yield* run('SELECT ?g WHERE { GRAPH ?g { ?s ex:knows ?o } }');
      expect(graphs.rows).toEqual(['{ ?g → <http://example.org/g1> }']);
      const values = yield* run('SELECT ?x WHERE { VALUES ?x { "new" ex:alice } }');
      expect(values.rows).toEqual(['{ ?x → "new" }', '{ ?x → <http://example.org/alice> }']);
    }),
  );

  it.effect('keeps the order of the top counts', () =>
    Effect.gen(function* () {
      const store = yield* SqlStore.SqlStore;
      yield* store.insert(
        globalThis.Array.from({ length: 5 }, (_, liked) =>
          globalThis.Array.from({ length: liked + 1 }, (__, fan) =>
            Term.quad(ex(`fan${fan}`), ex('likes'), ex(`thing${liked}`)),
          ),
        ).flat(),
      );
      const top = yield* Engine.make(store)
        .select(
          `${PREFIX}SELECT ?t WHERE { ?f ex:likes ?t } GROUP BY ?t ORDER BY DESC(COUNT(*)) LIMIT 3`,
        )
        .pipe(Effect.flatMap(({ bindings }) => Stream.runCollect(bindings)));
      expect(top.map((solution) => solution.toString())).toEqual([
        '{ ?t → <http://example.org/thing4> }',
        '{ ?t → <http://example.org/thing3> }',
        '{ ?t → <http://example.org/thing2> }',
      ]);
    }).pipe(withLayer(layerSqlite({ filename: ':memory:' }))),
  );

  it.effect('leaves untranslatable nodes to the engine, translating their children', () =>
    Effect.gen(function* () {
      const { rows, events } = yield* run(
        'SELECT ?n WHERE { ?p ex:name ?n FILTER(REGEX(?n, "^[AB]")) } ORDER BY ?n',
      );
      expect(rows.length).toBe(2);
      expect(events[0]).toMatchObject({ _tag: 'Declined' });
      expect(
        events.some(
          (event) =>
            Predicate.isTagged(event, 'Executed') && Predicate.isTagged(event.operation, 'Bgp'),
        ),
      ).toBe(true);
    }),
  );

  it.effect('falls back to the engine when the data needs exact comparisons SQL cannot do', () =>
    Effect.gen(function* () {
      const quads = [
        ...data,
        Term.quad(ex('x'), ex('age'), Xsd.float(25)),
        Term.quad(
          ex('y'),
          ex('age'),
          Term.literal('2020-01-01', Term.namedNode('http://www.w3.org/2001/XMLSchema#date')),
        ),
      ];
      const { rows, events } = yield* run(
        'SELECT ?p WHERE { ?p ex:age ?a . ?q ex:age ?b FILTER(?a < ?b) }',
        quads,
      );
      expect(events[0]).toMatchObject({
        _tag: 'Declined',
        reason: 'The data contains values SQL cannot compare exactly',
      });
      expect(rows.length).toBeGreaterThan(0);
      // Comparisons with constants of a known class remain in SQL.
      const constant = yield* run('SELECT ?p WHERE { ?p ex:age ?a FILTER(?a < 26) }', quads);
      expect(constant.events[0]?._tag).toBe('Executed');
      expect(constant.rows).toEqual([
        '{ ?p → <http://example.org/bob> }',
        '{ ?p → <http://example.org/x> }',
      ]);
    }),
  );
});

const compilePostgres = (query: string) => {
  const algebra = Translate.translateQuery(Parser.parseQueryUnsafe(PREFIX + query));
  let next = 1;
  const ids = MutableHashMap.empty<string, number>();
  return Translation.compile(
    algebra.input,
    {
      dialect: Dialect.postgres,
      tables: Dialect.tables(),
      dataset: { defaultGraph: 'default', namedGraphs: 'all' },
      activeGraph: { _tag: 'DefaultGraph' },
    },
    (groundTerm) =>
      Option.getOrElse(MutableHashMap.get(ids, groundTerm.key), () => {
        const id = next++;
        MutableHashMap.set(ids, groundTerm.key, id);
        return id;
      }),
  );
};

describe('PostgreSQL SQL generation', () => {
  it('uses numbered placeholders, typed NULLs and binary collation', () => {
    const result = compilePostgres(
      'SELECT ?n ?m WHERE { ?p ex:name ?n OPTIONAL { ?p ex:nick ?m } FILTER(?n < "B" && CONTAINS(?n, "o")) }',
    );
    assert(Result.isSuccess(result));
    const { sql, params } = result.success;
    expect(sql).not.toContain('?');
    expect(sql).toContain('$1');
    expect(sql).toContain('COLLATE "C"');
    expect(sql).toContain('strpos(');
    expect(params).toEqual(expect.arrayContaining(['B', 'o']));
    const union = compilePostgres('SELECT * WHERE { { ?a ex:p ?b } UNION { ?a ex:q ?c } }');
    assert(Result.isSuccess(union));
    expect(union.success.sql).toContain('CAST(NULL AS BIGINT)');
  });

  it('declares a schema with an md5 key index', () => {
    const ddl = Dialect.postgres.schema(Dialect.tables()).join('\n');
    expect(ddl).toContain('md5(value)');
    expect(ddl).toContain('GENERATED BY DEFAULT AS IDENTITY');
    expect(Dialect.sqlite.schema(Dialect.tables('x_')).join('\n')).toContain('WITHOUT ROWID');
  });

  it('reports untranslatable algebra', () => {
    const result = compilePostgres('SELECT ?s WHERE { ?s ex:p+ ?s }');
    expect(Result.isFailure(result)).toBe(true);
  });
});

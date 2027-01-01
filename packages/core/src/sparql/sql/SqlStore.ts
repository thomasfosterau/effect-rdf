/**
 * A SQL storage backend for the SPARQL engine, built on Effect's SQL
 * abstraction (`effect/sql`).
 *
 * The store keeps a dictionary of interned terms (RDF 1.2 triple terms
 * included, referencing their components) and a table of quads of term ids
 * indexed in four orders (`spog`, `posg`, `ospg`, `gspo`). It implements the
 * `QuadStore` service of `@thomasfosterau/effect-rdf/sparql` — streaming pattern
 * matching, statistics, updates, named graph management and transactions
 * (mapped to `SqlClient.withTransaction`) — and a `QueryCapability` that
 * translates SPARQL algebra to SQL (see `Translation`), so that the engine
 * runs whole queries (or the largest translatable subtrees) in the database.
 *
 * The store is driver-agnostic: `layer` runs over whichever `SqlClient`
 * the context provides, in the SQLite (3.35 or later) or PostgreSQL dialect
 * (`Dialect.fromClient`). A backend for one driver (a ready store layer that
 * also provides that driver's `SqlClient`) is a package of its own,
 * `@thomasfosterau/effect-sparql-<driver>`.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as HashMap from 'effect/HashMap';
import * as HashSet from 'effect/HashSet';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Order from 'effect/Order';
import * as Migrator from 'effect/sql/Migrator';
import * as SqlClient from 'effect/sql/SqlClient';
import * as SqlError from 'effect/sql/SqlError';
import * as Stream from 'effect/Stream';
import * as Term from '../../Term.ts';
import type * as Algebra from '../Algebra.ts';
import * as B from '../Bindings.ts';
import * as Store from '../Store.ts';
import * as Dialect from './Dialect.ts';
import * as StringMap from '../internal/stringMap.ts';
import * as Decode from './internal/decode.ts';
import { num, str } from './internal/decode.ts';
import * as Enc from './internal/encoding.ts';
import * as Translation from './Translation.ts';

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * An event reported to `SqlStoreOptions.onQuery` for every algebra node the
 * engine offers to the store: either it was translated to SQL and executed,
 * or it was declined (and evaluated by the engine).
 *
 * @since 0.1.0
 * @category models
 */
export type QueryEvent =
  | {
      readonly _tag: 'Executed';
      readonly operation: Algebra.Operation;
      readonly sql: string;
      readonly params: ReadonlyArray<unknown>;
      readonly rows: number;
    }
  | {
      readonly _tag: 'Declined';
      readonly operation: Algebra.Operation;
      readonly reason: string;
    };

/**
 * Options of the SQL store.
 *
 * @since 0.1.0
 * @category models
 */
export interface SqlStoreOptions {
  /** The SQL dialect; detected from the `SqlClient` by default. */
  readonly dialect?: Dialect.Dialect;
  /** The prefix of the table names (default `rdf_`). */
  readonly tablePrefix?: string;
  /** Whether to create / migrate the schema when the store is built (default `true`). */
  readonly migrate?: boolean;
  /** Whether to translate SPARQL algebra to SQL (default `true`). */
  readonly translate?: boolean;
  /** The number of quads per insert / delete statement (default 500). */
  readonly batchSize?: number;
  /** The number of quads per page of `match` (default 5000). */
  readonly pageSize?: number;
  /** Debug hook: called for every algebra node offered to the store. */
  readonly onQuery?: (event: QueryEvent) => void;
}

/**
 * The SQL store: a `QuadStore` with native SPARQL-to-SQL evaluation and some
 * SQL-specific extras.
 *
 * @since 0.1.0
 * @category models
 */
export interface SqlStoreShape extends Store.QuadStoreShape {
  readonly dialect: Dialect.Dialect;
  readonly tables: Dialect.Tables;
  /** The native algebra evaluation (also available as `query`). */
  readonly capability: Store.QueryCapability;
  /**
   * Translates an algebra tree for the given evaluation context, resolving
   * constants against the dictionary (for inspection and debugging).
   */
  readonly compile: (
    op: Algebra.Operation,
    context?: Partial<Pick<Store.EvaluationContext, 'dataset' | 'activeGraph'>>,
  ) => Effect.Effect<Result.Result<Translation.CompiledQuery, string>, Store.StoreError>;
  /** The number of terms in the dictionary. */
  readonly termCount: Effect.Effect<number, Store.StoreError>;
}

/**
 * The SQL store service.
 *
 * @since 0.1.0
 * @category services
 */
export class SqlStore extends Context.Service<SqlStore, SqlStoreShape>()(
  '@thomasfosterau/effect-rdf/sparql/sql/SqlStore',
) {}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

const storeError = (message: string) => (cause: unknown) =>
  cause instanceof Store.StoreError
    ? cause
    : new Store.StoreError({
        message: `${message}: ${Predicate.isError(cause) ? cause.message : String(cause)}`,
        cause,
      });

const chunks = <A>(items: ReadonlyArray<A>, size: number): Array<ReadonlyArray<A>> =>
  globalThis.Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );

/** The distinct values of `items`, in order of first occurrence. */
const distinct = <A extends string | number>(items: Iterable<A>): Array<A> =>
  Array.fromIterable(MutableHashSet.fromIterable(items));

const depth = (groundTerm: Term.GroundTerm): number =>
  Term.isTriple(groundTerm)
    ? 1 + Math.max(depth(groundTerm.subject), depth(groundTerm.predicate), depth(groundTerm.object))
    : 0;

const CACHE_LIMIT = 200_000;

/** How many terms one statement reads. */
const TERMS_AT_ONCE = 5000;

const DEFAULT_DATASET: Store.DatasetSpec = { defaultGraph: 'default', namedGraphs: 'all' };

/**
 * The schema migrations of the store (for `effect/sql/Migrator`): a record of
 * `<id>_<name>` to migration effect.
 *
 * @since 0.1.0
 * @category schema
 */
export const migrations = (dialect: Dialect.Dialect, tables: Dialect.Tables) => ({
  '1_create_rdf_store': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.forEach(dialect.schema(tables), (statement) => sql.unsafe(statement), {
      concurrency: 1,
      discard: true,
    });
  }),
});

/**
 * Creates or migrates the store's schema.
 *
 * @since 0.1.0
 * @category schema
 */
export const migrate = (
  options: Pick<SqlStoreOptions, 'dialect' | 'tablePrefix'> = {},
): Effect.Effect<void, Store.StoreError, SqlClient.SqlClient> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const dialect = options.dialect ?? (yield* Dialect.fromClient(sql));
    const tables = Dialect.tables(options.tablePrefix);
    yield* Migrator.make({})({
      loader: Migrator.fromRecord(migrations(dialect, tables)),
      table: tables.migrations,
    });
  }).pipe(Effect.mapError(storeError('Migration failed')));

// -----------------------------------------------------------------------------
// Constructor
// -----------------------------------------------------------------------------

/** Term ids by term key. */
type Ids = Map<string, number>;

const idAt = (ids: Ids, key: string): Option.Option<number> => Option.fromUndefinedOr(ids.get(key));

/** The dictionary key of a `id, kind, value, datatype, lang, dir` result row. */
const rowKeyOf = (result: ReadonlyArray<unknown>) =>
  Enc.rowKey({
    kind: num(result[1]),
    value: str(result[2]),
    datatype: str(result[3]),
    lang: str(result[4]),
    dir: str(result[5]),
  });

/** A term to intern, its dictionary row and the row's key. */
interface Encoded {
  readonly term: Term.GroundTerm;
  readonly row: Enc.TermRow;
  readonly key: string;
}

/** A dictionary row and its id, if it has one. */
interface Found {
  readonly encoded: Encoded;
  readonly id: Option.Option<number>;
}

const withKey = (term: Term.GroundTerm, row: Enc.TermRow): Encoded => ({
  term,
  row,
  key: Enc.rowKey(row),
});

/**
 * The dictionary rows of one depth level of terms; a triple term whose
 * components have no id yet is left out.
 */
const encodeLevel = (
  level: MutableHashMap.MutableHashMap<string, Term.GroundTerm>,
  ids: Ids,
): Array<Encoded> =>
  Array.filterMap(MutableHashMap.values(level), (value): Result.Result<Encoded, void> => {
    if (!Term.isTriple(value)) return Result.succeed(withKey(value, Enc.encode(value)));
    const firstOption = idAt(ids, value.subject.key);
    const secondOption = idAt(ids, value.predicate.key);
    const thirdOption = idAt(ids, value.object.key);
    return Option.isSome(firstOption) && Option.isSome(secondOption) && Option.isSome(thirdOption)
      ? Result.succeed(
          withKey(
            value,
            Enc.encode(value, [firstOption.value, secondOption.value, thirdOption.value]),
          ),
        )
      : Result.failVoid;
  });

/** The id of a term or graph (`0` for the default graph), if it has one. */
const idIn = (ids: Ids, target: Term.GroundTerm | Term.DefaultGraph): Option.Option<number> =>
  Term.isDefaultGraph(target) ? Option.some(0) : idAt(ids, target.key);

/** The `s, p, o, g` ids of a quad, if all its terms have one. */
const quadRow = (
  ids: Ids,
  quad: Term.Quad,
): Result.Result<readonly [number, number, number, number], void> => {
  const firstOption = idAt(ids, quad.subject.key);
  const secondOption = idAt(ids, quad.predicate.key);
  const thirdOption = idAt(ids, quad.object.key);
  const fourthOption = idIn(ids, quad.graph);
  return Option.isSome(firstOption) &&
    Option.isSome(secondOption) &&
    Option.isSome(thirdOption) &&
    Option.isSome(fourthOption)
    ? Result.succeed([
        firstOption.value,
        secondOption.value,
        thirdOption.value,
        fourthOption.value,
      ] as const)
    : Result.failVoid;
};

const INDEXES = [
  ['s', 'p', 'o', 'g'],
  ['p', 'o', 's', 'g'],
  ['o', 's', 'p', 'g'],
  ['g', 's', 'p', 'o'],
] as const;

/** The number of leading columns of an index that are bound. */
const boundPrefix = (idx: ReadonlyArray<string>, bound: MutableHashSet.MutableHashSet<string>) => {
  const index = idx.findIndex((character) => !MutableHashSet.has(bound, character));
  return index < 0 ? idx.length : index;
};

/** The index whose longest prefix of columns is bound (the first on a tie). */
interface BestIndex {
  readonly best: ReadonlyArray<string>;
  readonly prefix: number;
}

const indexFor = (bound: MutableHashSet.MutableHashSet<string>): ReadonlyArray<string> => {
  const first: BestIndex = { best: INDEXES[0], prefix: -1 };
  return Array.reduce(INDEXES, first, (acc, idx): BestIndex => {
    const count = boundPrefix(idx, bound);
    return count > acc.prefix ? { best: idx, prefix: count } : acc;
  }).best;
};

/** How many patterns' estimates are kept. */
const ESTIMATE_LIMIT = 1000;

/** The number of quads from which the database's statistics are kept. */
const ANALYZE_FROM = 1000;

/**
 * Creates a SQL store over the `SqlClient` service.
 *
 * @since 0.1.0
 * @category constructors
 */
export const make = (
  options: SqlStoreOptions = {},
): Effect.Effect<SqlStoreShape, Store.StoreError, SqlClient.SqlClient> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const dialect =
      options.dialect ??
      (yield* Effect.mapError(Dialect.fromClient(sql), storeError('Unsupported database')));
    const tables = Dialect.tables(options.tablePrefix);
    if (options.migrate !== false)
      yield* migrate({
        dialect,
        ...(options.tablePrefix !== undefined && { tablePrefix: options.tablePrefix }),
      });

    const tablesTerms = tables.terms;
    const Qt = tables.quads;
    const Gt = tables.graphs;
    const batchSize = Math.max(1, Math.min(options.batchSize ?? 500, 1000));
    const pageSize = Math.max(1, options.pageSize ?? 5000);
    const onQuery = options.onQuery;
    const ph = dialect.placeholder;

    // Caches of the (append-only) dictionary, only filled outside transactions.
    const idCache: Ids = StringMap.empty();
    const termCache = Decode.emptyTerms();

    const inTransaction = Effect.map(Effect.serviceOption(sql.transactionService), Option.isSome);

    const run = (text: string, params: ReadonlyArray<unknown> = []) =>
      sql.unsafe(text, params).values;
    const exec = (text: string, params: ReadonlyArray<unknown> = []) =>
      Effect.asVoid(sql.unsafe(text, params).raw);

    // --- term dictionary ------------------------------------------------------

    const lookupRows = (rows: ReadonlyArray<Encoded>) => {
      const found: Ids = StringMap.empty();
      const values = distinct(rows.map((row) => row.row.value));
      return Effect.as(
        Effect.forEach(
          chunks(values, 500),
          (chunk) => {
            const list = chunk
              .map((_, index) => dialect.valueKey(dialect.castText(ph(index + 1))))
              .join(', ');
            return Effect.map(
              run(
                `SELECT id, kind, value, datatype, lang, dir FROM ${tablesTerms} WHERE ${dialect.valueKey('value')} IN (${list})`,
                chunk,
              ),
              (result) =>
                result.forEach((inputs) => {
                  found.set(rowKeyOf(inputs), num(inputs[0]));
                }),
            );
          },
          { concurrency: 1, discard: true },
        ),
        found,
      );
    };

    /** Inserts dictionary rows; returns the ids of the rows that were new. */
    const insertRows = (rows: ReadonlyArray<Encoded>) =>
      Effect.gen(function* () {
        const inserted: Ids = StringMap.empty();
        yield* Effect.forEach(
          chunks(rows, 500),
          Effect.fnUntraced(function* (chunk) {
            const params: Array<unknown> = [];
            const tuples = chunk.map(({ row }) => {
              const base = params.length;
              // An absent component or number is SQL `NULL`.
              params.push(
                row.kind,
                row.value,
                row.datatype,
                row.lang,
                row.dir,
                Option.getOrNull(row.sub),
                Option.getOrNull(row.pre),
                Option.getOrNull(row.obj),
                row.cls,
                Option.getOrNull(row.num),
              );
              return `(${globalThis.Array.from({ length: 10 }, (_, index) => {
                const path = ph(base + index + 1);
                return index >= 1 && index <= 4
                  ? dialect.castText(path)
                  : index === 9
                    ? dialect.castDouble(path)
                    : dialect.castId(path);
              }).join(', ')})`;
            });
            const result = yield* run(
              `INSERT INTO ${tablesTerms} (kind, value, datatype, lang, dir, sub, pre, obj, cls, num) VALUES ${tuples.join(', ')} ON CONFLICT DO NOTHING RETURNING id, kind, value, datatype, lang, dir`,
              params,
            );
            result.forEach((inputs) => {
              inserted.set(rowKeyOf(inputs), num(inputs[0]));
            });
          }),
          { concurrency: 1, discard: true },
        );
        const classes = distinct(rows.map((row) => row.row.cls));
        if (Array.isReadonlyArrayNonEmpty(classes)) {
          yield* exec(
            `INSERT INTO ${tables.classes} (cls) VALUES ${classes.map((code) => `(${code})`).join(', ')} ON CONFLICT DO NOTHING`,
          );
        }

        return inserted;
      });

    /**
     * The ids of dictionary rows (none for a row not in the dictionary). With
     * `create`, rows are inserted first (new rows come back with their ids) and
     * the rest looked up.
     */
    const findIds = (rows: ReadonlyArray<Encoded>, create: boolean) =>
      Effect.gen(function* () {
        if (!create) {
          const found = yield* lookupRows(rows);
          return rows.map((encoded): Found => ({
            encoded,
            id: idAt(found, encoded.key),
          }));
        }
        const inserted = yield* insertRows(rows);
        const first = rows.map((encoded): Found => ({
          encoded,
          id: idAt(inserted, encoded.key),
        }));
        const existing = first.filter(({ id }) => Option.isNone(id)).map(({ encoded }) => encoded);
        if (Array.isReadonlyArrayEmpty(existing)) return first;
        const more = yield* lookupRows(existing);

        return first.map((found): Found =>
          Option.isSome(found.id)
            ? found
            : { encoded: found.encoded, id: idAt(more, found.encoded.key) },
        );
      });

    /**
     * The dictionary ids of terms (by key). With `create`, missing terms are
     * interned; otherwise they are absent from the result. The result is `seen`, with the ids
     * that were found before, if there is one.
     */
    const resolveTerms = (
      terms: Iterable<Term.GroundTerm>,
      create: boolean,
      seen: Ids = StringMap.empty(),
    ) =>
      Effect.gen(function* () {
        const cacheable = !(yield* inTransaction);
        const result = seen;
        // The terms to look up by depth (components before the triple terms using them).
        const levels = MutableHashMap.empty<
          number,
          MutableHashMap.MutableHashMap<string, Term.GroundTerm>
        >();
        const levelAt = (delta: number) => {
          const found = MutableHashMap.get(levels, delta);
          if (Option.isSome(found)) return found.value;
          const level = MutableHashMap.empty<string, Term.GroundTerm>();
          MutableHashMap.set(levels, delta, level);
          return level;
        };
        const add = (groundTerm: Term.GroundTerm): void => {
          if (result.has(groundTerm.key)) return;
          const cached = idAt(idCache, groundTerm.key);
          if (Option.isSome(cached)) {
            result.set(groundTerm.key, cached.value);
            return;
          }
          const level = levelAt(depth(groundTerm));
          if (Option.isSome(MutableHashMap.get(level, groundTerm.key))) return;
          MutableHashMap.set(level, groundTerm.key, groundTerm);
          if (Term.isTriple(groundTerm)) {
            add(groundTerm.subject);
            add(groundTerm.predicate);
            add(groundTerm.object);
          }
        };
        Array.fromIterable(terms).forEach((term) => add(term));
        const depths = Array.sort(MutableHashMap.keys(levels), Order.Number);
        yield* Effect.forEach(
          depths,
          Effect.fnUntraced(function* (delta) {
            const rows = encodeLevel(levelAt(delta), result);
            if (Array.isReadonlyArrayEmpty(rows)) return;
            const found = yield* findIds(rows, create);
            found.forEach(({ encoded: { term }, id }) => {
              if (Option.isNone(id)) return;
              result.set(term.key, id.value);
              if (cacheable) {
                if (idCache.size >= CACHE_LIMIT) idCache.clear();
                idCache.set(term.key, id.value);
              }
            });
          }),
          { concurrency: 1, discard: true },
        );

        return result;
      });

    // --- decoding -------------------------------------------------------------

    /** Reads the dictionary rows of `ids` into a decode state. */
    const fetchTerms = (state: Decode.DecodeState, ids: ReadonlyArray<number>) =>
      Effect.map(
        // Unprepared: the ids are in the text, which no other query has.
        sql.unsafe(
          `SELECT id, kind, value, datatype, lang, dir FROM ${tablesTerms} WHERE id IN (${ids.join(', ')})`,
        ).valuesUnprepared,
        (rows) =>
          rows.forEach((row) => {
            const id = num(row[0]);
            const decoded = Enc.decode(
              num(row[1]),
              str(row[2]),
              str(row[3]),
              str(row[4]),
              str(row[5]),
            );
            if (Enc.isComponentIds(decoded)) state.triples.set(id, decoded);
            else state.known.set(id, decoded);
          }),
      );

    /** Reads terms, and the components of the triple terms among them, until none is missing. */
    const complete = (
      state: Decode.DecodeState,
      ids: Iterable<number>,
    ): Effect.Effect<void, Store.StoreError | SqlError.SqlError> =>
      Effect.suspend(() => {
        const missing = Decode.unresolved(state, ids, termCache);
        if (Array.isReadonlyArrayEmpty(missing)) return Effect.void;
        return Effect.forEach(
          chunks(missing, TERMS_AT_ONCE),
          (chunk) =>
            Effect.flatMap(fetchTerms(state, chunk), () =>
              Option.match(
                Array.findFirst(chunk, (id) => !Decode.isResolved(state, id)),
                {
                  onNone: () => Effect.void,
                  onSome: (id) =>
                    Effect.fail(new Store.StoreError({ message: `Unknown term id ${id}` })),
                },
              ),
            ),
          { concurrency: 1, discard: true },
        ).pipe(
          Effect.flatMap(() =>
            complete(
              state,
              missing.flatMap((id) => state.triples.get(id) ?? []),
            ),
          ),
        );
      });

    const remember = (state: Decode.DecodeState) =>
      Effect.map(inTransaction, (inTx) => {
        if (inTx) return;
        if (termCache.size + state.known.size > CACHE_LIMIT) termCache.clear();
        state.known.forEach((groundTerm, id) => {
          termCache.set(id, groundTerm);
        });
      });

    /** The terms with the given ids. */
    const readTerms = (ids: Iterable<number>) =>
      Effect.gen(function* () {
        const state = Decode.newState();
        yield* complete(state, ids);
        yield* remember(state);

        return state;
      });

    // --- quads ------------------------------------------------------------------

    const patternConditions = (pattern: Store.QuadPattern) =>
      Effect.gen(function* () {
        const positions = [
          ['s', pattern.subject],
          ['p', pattern.predicate],
          ['o', pattern.object],
          ['g', pattern.graph],
        ] as const;
        const present = Array.filterMap(positions, ([column, target]) =>
          target === undefined ? Result.failVoid : Result.succeed({ column, t: target }),
        );
        const ids = yield* resolveTerms(
          Array.filterMap(present, ({ t: target }) =>
            Term.isDefaultGraph(target) ? Result.failVoid : Result.succeed(target),
          ),
          false,
        );

        // A term that is not in the dictionary matches nothing.
        return Option.all(
          present.map(({ column, t: target }) =>
            Option.map(idIn(ids, target), (id): readonly [string, number] => [column, id]),
          ),
        );
      });

    const decodeQuads = (rows: ReadonlyArray<ReadonlyArray<unknown>>) =>
      Effect.gen(function* () {
        const quads = rows.map((row) => row.map(num));
        // The default graph (`0`) is no term.
        const state = yield* readTerms(quads.flatMap((ids) => ids.filter((id) => id !== 0)));

        // The store only inserts quads, so each column decodes to its position's kind and a
        // non-zero graph to an IRI or blank node.
        return quads.map(
          ([subject = 0, predicate = 0, object = 0, graph = 0]) =>
            new Term.Quad(
              Decode.termAs(state, subject, Decode.isSubject, 'subject'),
              Decode.termAs(state, predicate, Term.isNamedNode, 'predicate'),
              Decode.termOf(state, object),
              graph === 0
                ? Term.defaultGraph
                : Decode.termAs(state, graph, Decode.isGraphName, 'graph name'),
            ),
        );
      });

    const match = (pattern: Store.QuadPattern): Stream.Stream<Term.Quad, Store.StoreError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const conds = yield* patternConditions(pattern);

          if (Option.isNone(conds)) return Stream.empty;
          const bound = MutableHashSet.fromIterable(conds.value.map(([character]) => character));
          const order = indexFor(bound);
          const where = conds.value.map(([character, id]) => `${character} = ${id}`);
          const page = (after: Option.Option<ReadonlyArray<number>>) => {
            const weights = Option.match(after, {
              onNone: () => where,
              onSome: (cursor) => [...where, `(${order.join(', ')}) > (${cursor.join(', ')})`],
            });
            return `SELECT s, p, o, g FROM ${Qt}${Array.isReadonlyArrayNonEmpty(weights) ? ` WHERE ${weights.join(' AND ')}` : ''} ORDER BY ${order.join(', ')} LIMIT ${pageSize}`;
          };
          // The first page has no cursor.
          return Stream.paginate(Option.none<ReadonlyArray<number>>(), (after) =>
            Effect.gen(function* () {
              const rows = yield* run(page(after));
              const quads = yield* decodeQuads(rows);

              const next =
                rows.length < pageSize
                  ? Option.none()
                  : Option.map(Array.last(rows), (last) =>
                      Option.some(
                        order.map((character) =>
                          num(last[['s', 'p', 'o', 'g'].indexOf(character)]),
                        ),
                      ),
                    );
              return [quads, next] as const;
            }),
          );
        }),
      ).pipe(Stream.mapError(storeError('match failed')));

    const countWhere = (pattern: Store.QuadPattern, limit: Option.Option<number>) =>
      Effect.gen(function* () {
        const conds = yield* patternConditions(pattern);
        if (Option.isNone(conds)) return 0;
        const where = conds.value.map(([character, id]) => `${character} = ${id}`);
        const filter = Array.isReadonlyArrayNonEmpty(where) ? ` WHERE ${where.join(' AND ')}` : '';
        const rows = yield* run(
          Option.match(limit, {
            onNone: () => `SELECT COUNT(*) FROM ${Qt}${filter}`,
            onSome: (count) =>
              `SELECT COUNT(*) FROM (SELECT 1 FROM ${Qt}${filter} LIMIT ${count}) x`,
          }),
        );

        return num(rows[0]?.[0] ?? 0);
      }).pipe(Effect.mapError(storeError('count failed')));

    // Every query estimates each of its patterns, and a hint may be out of date. Writes of this
    // store clear it, as they can change which order is best.
    const estimates = MutableHashMap.empty<string, number>();

    const estimate = (pattern: Store.QuadPattern) => {
      const key = [pattern.subject, pattern.predicate, pattern.object, pattern.graph]
        .map((term) => term?.key ?? '')
        .join('\u0001');
      return Option.match(MutableHashMap.get(estimates, key), {
        onSome: Effect.succeed,
        onNone: () =>
          Effect.map(countWhere(pattern, Option.some(10_000)), (count) => {
            if (MutableHashMap.size(estimates) >= ESTIMATE_LIMIT) MutableHashMap.clear(estimates);
            MutableHashMap.set(estimates, key, count);
            return count;
          }),
      });
    };

    const quadIds = (quads: Iterable<Term.Quad>, create: boolean, seen?: Ids) =>
      Effect.gen(function* () {
        MutableHashMap.clear(estimates);
        const list = Array.fromIterable(quads);
        const terms: Array<Term.GroundTerm> = [];
        list.forEach((quad) => {
          terms.push(quad.subject, quad.predicate, quad.object);
          if (!Term.isDefaultGraph(quad.graph)) terms.push(quad.graph);
        });
        const ids = yield* resolveTerms(terms, create, seen);

        return Array.filterMap(list, (quad) => quadRow(ids, quad));
      });

    const tuples = (rows: ReadonlyArray<readonly [number, number, number, number]>) => {
      const params: Array<number> = [];
      const text = rows
        .map((row) => {
          const base = params.length;
          params.push(...row);
          return `(${row.map((_, index) => dialect.castId(ph(base + index + 1))).join(', ')})`;
        })
        .join(', ');
      return { text, params };
    };

    /** Runs one statement per `batchSize` quad-id rows, `statement` building it from the tuples. */
    const execBatches = (
      rows: ReadonlyArray<readonly [number, number, number, number]>,
      statement: (tuplesText: string) => string,
    ) =>
      Effect.forEach(
        chunks(rows, batchSize),
        (chunk) => {
          const { text, params } = tuples(chunk);
          return exec(statement(text), params);
        },
        { concurrency: 1, discard: true },
      );

    // Quads given to `insert`, in all and when the statistics were last refreshed.
    let inserted = 0;
    let analyzed = 0;

    /** Refreshes the statistics once the store has doubled, outside a transaction. */
    const refreshStatistics = Effect.suspend(() => {
      if (inserted < Math.max(ANALYZE_FROM, analyzed * 2)) return Effect.void;
      return Effect.flatMap(inTransaction, (inside) => {
        if (inside) return Effect.void;
        analyzed = inserted;
        // They only make queries faster, so a database that refuses is no failure.
        return Effect.ignore(
          Effect.forEach(dialect.analyze?.(tables) ?? [], (statement) => exec(statement), {
            concurrency: 1,
            discard: true,
          }),
        );
      });
    });

    const insert = (quads: Iterable<Term.Quad>) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const list = globalThis.Array.from(quads);
            inserted += list.length;
            // The batches share most of their terms, which a transaction cannot put in the cache.
            const seen: Ids = StringMap.empty();
            yield* Effect.forEach(
              chunks(list, batchSize * 4),
              (batch) =>
                Effect.flatMap(quadIds(batch, true, seen), (rows) =>
                  execBatches(
                    rows,
                    (text) =>
                      `INSERT INTO ${Qt} (s, p, o, g) VALUES ${text} ON CONFLICT DO NOTHING`,
                  ),
                ),
              { concurrency: 1, discard: true },
            );
          }),
        )
        .pipe(
          Effect.mapError(storeError('insert failed')),
          Effect.tap(() => refreshStatistics),
        );

    const del = (quads: Iterable<Term.Quad>) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const rows = yield* quadIds(quads, false);
            yield* execBatches(
              rows,
              (text) => `DELETE FROM ${Qt} WHERE (s, p, o, g) IN (VALUES ${text})`,
            );
          }),
        )
        .pipe(Effect.mapError(storeError('delete failed')));

    const decodeIds = (ids: ReadonlyArray<number>) =>
      // The ids come from the graph table and the quads' graph column, so they decode to IRIs
      // or blank nodes.
      Effect.map(readTerms(ids), (state) =>
        ids.map((id) => Decode.termAs(state, id, Decode.isGraphName, 'graph name')),
      );

    const graphs: Stream.Stream<Term.NamedNode | Term.BlankNode, Store.StoreError> = Stream.unwrap(
      Effect.gen(function* () {
        const rows = yield* run(
          `SELECT id FROM ${Gt} UNION SELECT DISTINCT g FROM ${Qt} WHERE g <> 0`,
        );

        return Stream.fromArray(yield* decodeIds(rows.map((row) => num(row[0]))));
      }),
    ).pipe(Stream.mapError(storeError('graphs failed')));

    const graphIdOf = (graph: Term.NamedNode | Term.BlankNode, create: boolean) =>
      Effect.map(resolveTerms([graph], create), (ids) => idAt(ids, graph.key));

    const hasGraph = (graph: Term.NamedNode | Term.BlankNode) =>
      Effect.gen(function* () {
        const found = yield* graphIdOf(graph, false);
        if (Option.isNone(found)) return false;
        const id = found.value;
        const rows = yield* run(
          `SELECT 1 WHERE EXISTS (SELECT 1 FROM ${Gt} WHERE id = ${id}) OR EXISTS (SELECT 1 FROM ${Qt} WHERE g = ${id})`,
        );

        return Array.isReadonlyArrayNonEmpty(rows);
      }).pipe(Effect.mapError(storeError('hasGraph failed')));

    const createGraph = (graph: Term.NamedNode | Term.BlankNode) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const id = yield* graphIdOf(graph, true);
            if (Option.isNone(id)) return;
            yield* exec(`INSERT INTO ${Gt} (id) VALUES (${id.value}) ON CONFLICT DO NOTHING`);
          }),
        )
        .pipe(Effect.mapError(storeError('createGraph failed')));

    const dropGraph = (graph: Term.NamedNode | Term.BlankNode) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const id = yield* graphIdOf(graph, false);
            if (Option.isNone(id)) return;
            MutableHashMap.clear(estimates);
            yield* exec(`DELETE FROM ${Qt} WHERE g = ${id.value}`);
            yield* exec(`DELETE FROM ${Gt} WHERE id = ${id.value}`);
          }),
        )
        .pipe(Effect.mapError(storeError('dropGraph failed')));

    const clear = (graph: Term.Graph) =>
      Effect.gen(function* () {
        const id = Term.isDefaultGraph(graph) ? Option.some(0) : yield* graphIdOf(graph, false);
        if (Option.isNone(id)) return;
        MutableHashMap.clear(estimates);
        yield* exec(`DELETE FROM ${Qt} WHERE g = ${id.value}`);
      }).pipe(Effect.mapError(storeError('clear failed')));

    const transaction = <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | Store.StoreError, R> =>
      sql.withTransaction(effect).pipe(
        Effect.mapError((entry) =>
          // SAFETY: `withTransaction` adds only `SqlError` to `E`, and that case was handled.
          SqlError.isSqlError(entry) ? storeError('transaction failed')(entry) : entry,
        ),
        Effect.tap(() => refreshStatistics),
      );

    // --- SPARQL to SQL ------------------------------------------------------------

    const storeClasses = Effect.map(run(`SELECT cls FROM ${tables.classes}`), (rows) =>
      HashSet.fromIterable(rows.map((row) => num(row[0]))),
    );

    const translationContext = (
      context?: Partial<Pick<Store.EvaluationContext, 'dataset' | 'activeGraph'>>,
    ): Translation.TranslationContext => ({
      dialect,
      tables,
      dataset: context?.dataset ?? DEFAULT_DATASET,
      activeGraph: context?.activeGraph ?? { _tag: 'DefaultGraph' },
    });

    const compile: SqlStoreShape['compile'] = (op, context) =>
      Effect.gen(function* () {
        const ctx = translationContext(context);
        const ids = yield* resolveTerms(Translation.constants(op, ctx), false);

        return Translation.compile(op, ctx, resolveIn(ids));
      }).pipe(Effect.mapError(storeError('compile failed')));

    const decodeSolutions = (
      compiled: Translation.CompiledQuery,
      rows: ReadonlyArray<ReadonlyArray<unknown>>,
    ) =>
      Effect.gen(function* () {
        const { solutions, holes } = Decode.solutionsOf(compiled.columns, rows, (id) =>
          id < 0 ? HashMap.get(compiled.locals, id) : Option.fromUndefinedOr(termCache.get(id)),
        );
        if (Array.isReadonlyArrayNonEmpty(holes)) {
          Decode.fill(holes, yield* readTerms(holes.map(({ id }) => id)));
        }

        return solutions;
      });

    const declined = new WeakSet<Algebra.Operation>();

    const capability: Store.QueryCapability = {
      evaluate: (op, context) => {
        if (options.translate === false) return Option.none();
        if (declined.has(op)) {
          declined.delete(op);
          return Option.none();
        }
        const ctx = translationContext(context);
        const check = Translation.compile(op, ctx, () => undefined);
        if (Result.isFailure(check)) {
          onQuery?.({ _tag: 'Declined', operation: op, reason: check.failure });
          return Option.none();
        }
        const stream: Stream.Stream<B.Bindings, Store.StoreError> = Stream.unwrap(
          Effect.gen(function* () {
            const ids = yield* resolveTerms(Translation.constants(op, ctx), false);
            const compiled = Translation.compile(op, ctx, resolveIn(ids));
            if (Result.isFailure(compiled)) {
              return yield* new Store.StoreError({ message: compiled.failure });
            }
            const success = compiled.success;
            if (
              Array.isReadonlyArrayNonEmpty(success.risks) &&
              Translation.isRisky(success, yield* storeClasses)
            ) {
              onQuery?.({
                _tag: 'Declined',
                operation: op,
                reason: 'The data contains values SQL cannot compare exactly',
              });
              declined.add(op);
              return Stream.mapError(context.evaluate(op), storeError('evaluation failed'));
            }
            const rows = yield* run(success.sql, success.params).pipe(
              Effect.withSpan('SqlStore.query', { attributes: { 'db.query.text': success.sql } }),
            );

            onQuery?.({
              _tag: 'Executed',
              operation: op,
              sql: success.sql,
              params: success.params,
              rows: rows.length,
            });
            return Stream.fromArray(yield* decodeSolutions(success, rows));
          }).pipe(Effect.mapError(storeError('SQL query failed'))),
        );
        return Option.some(stream);
      },
    };

    const termCount = Effect.map(run(`SELECT COUNT(*) FROM ${tablesTerms}`), (rows) =>
      num(rows[0]?.[0] ?? 0),
    ).pipe(Effect.mapError(storeError('termCount failed')));

    const store: SqlStoreShape = {
      dialect,
      tables,
      capability,
      compile,
      termCount,
      match,
      estimate,
      count: (pattern) => countWhere(pattern, Option.none()),
      graphs,
      hasGraph,
      insert,
      delete: del,
      createGraph,
      dropGraph,
      clear,
      transaction,
      query: capability,
    };
    return store;
  });

/** The `resolve` of `Translation.compile` over resolved term ids. */
const resolveIn = (ids: Ids) => (groundTerm: Term.GroundTerm) => ids.get(groundTerm.key);

// -----------------------------------------------------------------------------
// Layers
// -----------------------------------------------------------------------------

/**
 * A layer providing the SQL store as both `SqlStore` and the engine's
 * `QuadStore` (whose `query` is the SPARQL-to-SQL `QueryCapability`), over
 * the `SqlClient` service.
 *
 * @since 0.1.0
 * @category layers
 */
export const layer = (
  options: SqlStoreOptions = {},
): Layer.Layer<SqlStore | Store.QuadStore, Store.StoreError, SqlClient.SqlClient> =>
  Layer.effectContext(
    Effect.map(make(options), (store) =>
      Context.make(SqlStore, store).pipe(Context.add(Store.QuadStore, store)),
    ),
  );

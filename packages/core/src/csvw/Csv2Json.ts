/**
 * Generating JSON from tabular data (CSV2JSON): an annotated table group to
 * JSON, in standard mode (an object with the group's tables and their rows,
 * notes and common properties) or minimal mode (an array of the objects the
 * rows describe), with nested objects where one cell's value URL is another
 * cell's subject.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import type * as Schema from 'effect/Schema';
import * as Datatype from './Datatype.ts';
import * as Table from './Table.ts';
import * as Json from './internal/json.ts';
import { optional } from './internal/object.ts';
import * as Url from './internal/url.ts';
import * as Vocab from './internal/vocab.ts';

/**
 * The conversion mode: `standard` describes the group, tables and rows;
 * `minimal` lists only the objects the rows describe.
 *
 * @since 0.1.0
 * @category models
 */
export type Mode = 'standard' | 'minimal';

/**
 * Options for `toJson`.
 *
 * @since 0.1.0
 * @category models
 */
export interface Options {
  /** The conversion mode (default `standard`). */
  readonly mode?: Mode;
}

/** The JSON value of a cell value (Interpreting datatypes). */
const jsonOf = (value: Datatype.Value): Schema.Json => {
  const base = Datatype.canonicalName(value.base);
  if (base === 'boolean') return value.lexical === 'true';
  if (Datatype.isNumeric(base)) {
    const count = Number(value.lexical);
    return Number.isFinite(count) ? count : value.lexical;
  }
  return value.lexical;
};

// -----------------------------------------------------------------------------
// JSON-LD to JSON (notes and common properties)
// -----------------------------------------------------------------------------

const commonToJson = (value: Schema.Json): Schema.Json => {
  if (Json.isArray(value)) return Array.map(value, commonToJson);
  if (!Json.isObject(value)) return value;
  if (Json.has(value, '@value')) return value['@value'] ?? null;
  const keys = Json.keys(value);
  const id = value['@id'];
  if (Array.length(keys) === 1 && Predicate.isString(id)) return id;
  return Json.mapValues(value, (innerValue, key) =>
    key === '@type'
      ? Json.isArray(innerValue)
        ? Array.map(innerValue, (target) =>
            Predicate.isString(target) ? Vocab.compact(Vocab.expand(target)) : target,
          )
        : Predicate.isString(innerValue)
          ? Vocab.compact(Vocab.expand(innerValue))
          : innerValue
      : commonToJson(innerValue),
  );
};

const annotations = (
  notes: ReadonlyArray<Schema.Json>,
  common: Readonly<Record<string, Schema.Json>>,
): Record<string, Schema.Json> => ({
  ...Record.map(common, commonToJson),
  ...optional(
    'notes',
    Option.map(Option.liftPredicate(notes, Array.isReadonlyArrayNonEmpty), (ns) =>
      Array.map(ns, commonToJson),
    ),
  ),
});

// -----------------------------------------------------------------------------
// Objects described by a row
// -----------------------------------------------------------------------------

interface Subject {
  readonly id: Option.Option<string>;
  readonly entries: ReadonlyArray<readonly [string, Entry]>;
}

type Entry = Data.TaggedEnum<{
  Url: { readonly url: string };
  Value: { readonly value: Schema.Json };
}>;

const Entry = Data.taggedEnum<Entry>();

const isUrl = Entry.$is('Url');

/** The subject a cell describes: its about URL, or `''` for the row's default subject. */
const subjectKey = (cell: Table.Cell): string => Option.getOrElse(cell.aboutUrl, () => '');

const flat = (value: Schema.Json): ReadonlyArray<Schema.Json> =>
  Json.isArray(value) ? value : [value];

const entryOf = (table: Table.Table, cell: Table.Cell): Option.Option<readonly [string, Entry]> => {
  const column = table.columns[cell.column];
  if (column === undefined || column.isSuppressed) return Option.none();
  const name = Option.match(cell.propertyUrl, {
    onNone: () => Url.decodeName(column.name),
    onSome: Vocab.compact,
  });
  return Option.match(cell.valueUrl, {
    onSome: (url) =>
      Option.some([name, Entry.Url({ url: name === '@type' ? Vocab.compact(url) : url })] as const),
    onNone: () =>
      Table.CellValue.$match(cell.value, {
        Null: () => Option.none(),
        Single: ({ value }) => Option.some([name, Entry.Value({ value: jsonOf(value) })] as const),
        List: ({ values }) =>
          Array.isReadonlyArrayNonEmpty(values)
            ? Option.some([name, Entry.Value({ value: Array.map(values, jsonOf) })] as const)
            : Option.none(),
      }),
  });
};

const subjectsOf = (table: Table.Table, row: Table.Row): ReadonlyArray<Subject> => {
  const order = Array.dedupe(Array.map(row.cells, subjectKey));
  return Array.flatMap(order, (key) => {
    const cells = Array.filter(row.cells, (cell) => subjectKey(cell) === key);
    const entries = Array.getSomes(Array.map(cells, (cell) => entryOf(table, cell)));
    if (!Array.isReadonlyArrayNonEmpty(entries)) return [];
    return [{ id: key === '' ? Option.none() : Option.some(key), entries }];
  });
};

interface Forest {
  /** The parent of each subject placed in the forest (`None` for a root). */
  readonly parent: HashMap.HashMap<number, Option.Option<number>>;
  /** Root subjects, in the order they became roots. */
  readonly roots: ReadonlyArray<number>;
}

/** The nesting algorithm (§Generating Nested Objects). */
const nest = (subjects: ReadonlyArray<Subject>): ReadonlyArray<Schema.Json> => {
  const urls = Array.flatMap(subjects, (subject) =>
    Array.flatMap(subject.entries, ([, entry]) => (isUrl(entry) ? [entry.url] : [])),
  );
  const counts = Array.reduce(urls, HashMap.empty<string, number>(), (accumulated, url) =>
    HashMap.set(accumulated, url, Option.getOrElse(HashMap.get(accumulated, url), () => 0) + 1),
  );
  const unique = (url: string) => Option.getOrElse(HashMap.get(counts, url), () => 0) === 1;
  const indexOfId = (id: string, except: number): Option.Option<number> =>
    Array.findFirstIndex(
      subjects,
      (subject, index) => index !== except && Option.exists(subject.id, (text) => text === id),
    );
  const rootOf = (forest: Forest, index: number): number =>
    Option.match(Option.flatten(HashMap.get(forest.parent, index)), {
      onNone: () => index,
      onSome: (position) => rootOf(forest, position),
    });
  const empty: Forest = { parent: HashMap.empty(), roots: [] };
  const forest = Array.reduce(subjects, empty, (acc, subject, index) => {
    const placed: Forest = HashMap.has(acc.parent, index)
      ? acc
      : {
          parent: HashMap.set(acc.parent, index, Option.none()),
          roots: Array.append(acc.roots, index),
        };
    return Array.reduce(subject.entries, placed, (accumulated, [, entry]) => {
      if (!isUrl(entry) || !unique(entry.url)) return accumulated;
      return Option.match(indexOfId(entry.url, index), {
        onNone: () => accumulated,
        onSome: (innerIndex) => {
          if (rootOf(accumulated, index) === innerIndex) return accumulated;
          if (Array.contains(accumulated.roots, innerIndex))
            return {
              parent: HashMap.set(accumulated.parent, innerIndex, Option.some(index)),
              roots: Array.filter(accumulated.roots, (root) => root !== innerIndex),
            };
          if (HashMap.has(accumulated.parent, innerIndex)) return accumulated;
          return {
            parent: HashMap.set(accumulated.parent, innerIndex, Option.some(index)),
            roots: accumulated.roots,
          };
        },
      });
    });
  });
  const isChildOf = (innerIndex: number, index: number): boolean =>
    Option.exists(
      Option.flatten(HashMap.get(forest.parent, innerIndex)),
      (position) => position === index,
    );
  const render = (index: number): Schema.Json => {
    const subject = subjects[index];
    if (subject === undefined) return null;
    const pairs = Array.map(subject.entries, ([name, entry]): readonly [string, Schema.Json] => {
      if (!isUrl(entry)) return [name, entry.value];
      return Option.match(
        Option.filter(
          indexOfId(entry.url, index),
          (innerIndex) => unique(entry.url) && isChildOf(innerIndex, index),
        ),
        { onNone: () => [name, entry.url], onSome: (innerIndex) => [name, render(innerIndex)] },
      );
    });
    const none: Record<string, Schema.Json> = {};
    const merged = Array.reduce(pairs, none, (acc, [name, value]) =>
      Option.match(Record.get(acc, name), {
        onNone: () => ({ ...acc, [name]: value }),
        onSome: (existing) => ({ ...acc, [name]: [...flat(existing), ...flat(value)] }),
      }),
    );
    return Option.match(subject.id, {
      onNone: () => merged,
      onSome: (id) => ({ '@id': id, ...merged }),
    });
  };
  return Array.map(forest.roots, render);
};

/**
 * Converts an annotated table group to JSON.
 *
 * @since 0.1.0
 * @category converting
 */
export const toJson = (group: Table.TableGroup, options: Options = {}): Schema.Json => {
  const tables = Array.filter(group.tables, (table) => !table.isSuppressed);
  if ((options.mode ?? 'standard') === 'minimal')
    return Array.flatMap(tables, (table) =>
      Array.flatMap(table.rows, (row) => nest(subjectsOf(table, row))),
    );
  return {
    ...Option.match(group.id, { onNone: () => ({}), onSome: (id) => ({ '@id': id }) }),
    ...annotations(group.notes, group.common),
    tables: Array.map(tables, (table) => ({
      ...Option.match(table.id, { onNone: () => ({}), onSome: (id) => ({ '@id': id }) }),
      url: table.url,
      ...annotations(table.notes, table.common),
      row: Array.map(table.rows, (row) => ({
        url: `${Url.withoutFragment(table.url)}#row=${row.sourceNumber}`,
        rownum: row.number,
        ...Array.match(row.titles, {
          onEmpty: () => ({}),
          onNonEmpty: (titles) => ({
            titles:
              Array.length(titles) === 1
                ? Array.headNonEmpty(titles).lexical
                : Array.map(titles, (title) => title.lexical),
          }),
        }),
        describes: nest(subjectsOf(table, row)),
      })),
    })),
  };
};

/**
 * `toJson` as an Effect, with a span.
 *
 * @since 0.1.0
 * @category converting
 */
export const convert = (
  group: Table.TableGroup,
  options: Options = {},
): Effect.Effect<Schema.Json> =>
  Effect.sync(() => toJson(group, options)).pipe(Effect.withSpan('Csv2Json.convert'));

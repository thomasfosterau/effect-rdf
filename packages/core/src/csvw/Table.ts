/**
 * The annotated tabular data model (Tabular Data Model §Tabular Data Models):
 * an already-parsed table (`Source`, rows of cell strings in file order) is
 * read with its dialect's row-level flags (skipped rows, header rows, comment
 * rows, blank rows, skipped columns, trimming), its embedded metadata is
 * extracted and checked against the metadata, and every cell is parsed with
 * its column's datatype into an annotated table, with the cell, primary-key
 * and foreign-key errors in a validation report.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Data from 'effect/Data';
import * as HashMap from 'effect/HashMap';
import * as Option from 'effect/Option';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import type * as Schema from 'effect/Schema';
import * as Datatype from './Datatype.ts';
import * as Metadata from './Metadata.ts';
import * as Report from './Report.ts';
import * as UriTemplate from './internal/uriTemplate.ts';
import * as Url from './internal/url.ts';
import * as Vocab from './internal/vocab.ts';

// -----------------------------------------------------------------------------
// Input
// -----------------------------------------------------------------------------

/**
 * An already-parsed tabular data file: its URL and its records, in file
 * order, as cell strings — every record, including skipped, header, comment
 * and blank ones, with quotes and escapes already removed. Trimming, comment
 * prefixes, skipped rows and columns and header rows are applied from the
 * table's dialect.
 *
 * @since 0.1.0
 * @category models
 */
export interface Source {
  readonly url: string;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
}

// -----------------------------------------------------------------------------
// Annotated model
// -----------------------------------------------------------------------------

/**
 * An annotated column, with every inherited property resolved.
 *
 * @since 0.1.0
 * @category models
 */
export interface Column {
  /** Position among the table's columns, from 1. */
  readonly number: number;
  /** Position in the source file, from 1 (`None` for a virtual column). */
  readonly sourceNumber: Option.Option<number>;
  readonly id: Option.Option<string>;
  /** The column name (percent-encoded when derived from a title). */
  readonly name: string;
  readonly titles: Metadata.LanguageMap;
  readonly isVirtual: boolean;
  readonly isSuppressed: boolean;
  readonly datatype: Datatype.Datatype;
  readonly default: string;
  readonly lang: string;
  readonly null: ReadonlyArray<string>;
  readonly ordered: boolean;
  readonly required: boolean;
  readonly separator: Option.Option<string>;
  readonly textDirection: 'ltr' | 'rtl' | 'auto';
  readonly aboutUrl: Option.Option<string>;
  readonly propertyUrl: Option.Option<string>;
  readonly valueUrl: Option.Option<string>;
  readonly common: Metadata.CommonProperties;
}

/**
 * The value of a cell: null, a single value, or a list of values (a column
 * with a `separator`).
 *
 * @since 0.1.0
 * @category models
 */
export type CellValue = Data.TaggedEnum<{
  /** No value (a variant without fields). */
  Null: { readonly value?: never };
  Single: { readonly value: Datatype.Value };
  List: { readonly values: ReadonlyArray<Datatype.Value> };
}>;

/**
 * Constructors and matchers for `CellValue`.
 *
 * @since 0.1.0
 * @category models
 */
export const CellValue = Data.taggedEnum<CellValue>();

const nullValue: CellValue = CellValue.Null({});

/**
 * An annotated cell.
 *
 * @since 0.1.0
 * @category models
 */
export interface Cell {
  /** Index of the cell's column in `Table.columns`. */
  readonly column: number;
  readonly stringValue: string;
  readonly value: CellValue;
  readonly errors: ReadonlyArray<string>;
  readonly aboutUrl: Option.Option<string>;
  readonly propertyUrl: Option.Option<string>;
  readonly valueUrl: Option.Option<string>;
  readonly ordered: boolean;
  readonly textDirection: 'ltr' | 'rtl' | 'auto';
}

/**
 * An annotated row.
 *
 * @since 0.1.0
 * @category models
 */
export interface Row {
  /** Position among the table's rows, from 1. */
  readonly number: number;
  /** Position in the source file, from 1. */
  readonly sourceNumber: number;
  readonly cells: ReadonlyArray<Cell>;
  /** The row titles (from the schema's `rowTitles` columns). */
  readonly titles: ReadonlyArray<Datatype.Value>;
}

/**
 * An annotated table.
 *
 * @since 0.1.0
 * @category models
 */
export interface Table {
  readonly url: string;
  readonly id: Option.Option<string>;
  readonly schemaId: Option.Option<string>;
  readonly isSuppressed: boolean;
  readonly tableDirection: Metadata.TableDirection;
  readonly dialect: Metadata.Dialect;
  readonly notes: ReadonlyArray<Schema.Json>;
  /** Non-core annotations: the table description's common properties. */
  readonly common: Metadata.CommonProperties;
  readonly columns: ReadonlyArray<Column>;
  readonly rows: ReadonlyArray<Row>;
  readonly primaryKey: ReadonlyArray<string>;
  readonly foreignKeys: ReadonlyArray<Metadata.ForeignKey>;
  readonly transformations: ReadonlyArray<Metadata.Transformation>;
}

/**
 * An annotated group of tables.
 *
 * @since 0.1.0
 * @category models
 */
export interface TableGroup {
  readonly id: Option.Option<string>;
  readonly notes: ReadonlyArray<Schema.Json>;
  readonly common: Metadata.CommonProperties;
  readonly tables: ReadonlyArray<Table>;
}

// -----------------------------------------------------------------------------
// Reading rows and embedded metadata
// -----------------------------------------------------------------------------

/**
 * A data row as read from a source: its source row number and its cells
 * (after skipped columns, trimmed).
 *
 * @since 0.1.0
 * @category models
 */
export interface SourceRow {
  readonly sourceNumber: number;
  readonly cells: ReadonlyArray<string>;
}

/**
 * What reading a source with a dialect yields: the embedded metadata (column
 * titles from the header rows, comment rows) and the data rows.
 *
 * @since 0.1.0
 * @category models
 */
export interface Embedded {
  readonly columns: ReadonlyArray<Metadata.Column>;
  readonly comments: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<SourceRow>;
}

interface Reading {
  readonly headers: Array<ReadonlyArray<string>>;
  readonly comments: Array<string>;
  readonly rows: Array<SourceRow>;
}

const trimCell = (value: string, trim: Metadata.Trim): string =>
  trim === 'true'
    ? value.trim()
    : trim === 'start'
      ? value.trimStart()
      : trim === 'end'
        ? value.trimEnd()
        : value;

const emptyColumn = (titles: Metadata.LanguageMap): Metadata.Column => ({
  ...Option.match(Option.flatMap(Array.head(Record.values(titles)), Array.head), {
    onNone: () => ({}),
    onSome: (titleName) => ({ titleName }),
  }),
  titles,
  isVirtual: false,
  isSuppressed: false,
  inherited: {},
  common: {},
});

/**
 * Reads a source with a dialect (Tabular Data Model §Parsing Tabular Data,
 * from the point a row's cells are known): skipped rows and comment rows
 * become comments, header rows become column titles in `lang`, and the
 * remaining rows (less blank ones when `skipBlankRows`) are the data.
 *
 * @since 0.1.0
 * @category reading
 */
export const read = (source: Source, dialect: Metadata.Dialect, lang: string): Embedded => {
  const prefix = Option.fromNullishOr(dialect.commentPrefix);
  const content = (cells: ReadonlyArray<string>) => Array.join(cells, dialect.delimiter);
  const comment = (cells: ReadonlyArray<string>): Option.Option<string> =>
    Option.flatMap(prefix, (path) => {
      const contentText = content(cells);
      return contentText.startsWith(path)
        ? Option.some(contentText.slice(path.length).trim())
        : Option.none();
    });
  const cellsOf = (cells: ReadonlyArray<string>) =>
    Array.map(Array.drop(cells, dialect.skipColumns), (cell) => trimCell(cell, dialect.trim));
  const numbered = Array.map(source.rows, (cells, index) => ({ cells, sourceNumber: index + 1 }));
  const [skipped, rest] = Array.splitAt(numbered, dialect.skipRows);
  const skippedComments = Array.flatMap(skipped, ({ cells }) =>
    Option.match(comment(cells), {
      onSome: (character) => [character],
      onNone: () => {
        const trimText = content(cells).trim();
        return trimText === '' ? [] : [trimText];
      },
    }),
  );
  // Header rows are the first `headerRowCount` rows that are not comments.
  const initial: Reading = { headers: [], comments: [], rows: [] };
  const state = Array.reduce(rest, initial, (acc, { cells, sourceNumber }) => {
    const option = comment(cells);
    if (Option.isSome(option)) {
      acc.comments.push(option.value);
      return acc;
    }
    if (Array.length(acc.headers) < dialect.headerRowCount) {
      acc.headers.push(cellsOf(cells));
      return acc;
    }
    const data = cellsOf(cells);
    if (dialect.shouldSkipBlankRows && Array.every(data, (datum) => datum === '')) return acc;
    acc.rows.push({ sourceNumber, cells: data });
    return acc;
  });
  const width = Math.max(
    0,
    ...Array.map(state.headers, Array.length),
    ...Array.map(Array.take(state.rows, 1), (row) => Array.length(row.cells)),
  );
  const columns = Array.makeBy(width, (index) => {
    const titles = Array.filter(
      Array.map(state.headers, (h) => ((h[index] ?? '').trim() === '' ? '' : (h[index] ?? ''))),
      (text) => text !== '',
    );
    return emptyColumn(Array.isReadonlyArrayNonEmpty(titles) ? { [lang]: titles } : {});
  });
  return {
    columns: dialect.headerRowCount === 0 ? Array.map(columns, () => emptyColumn({})) : columns,
    comments: Array.appendAll(skippedComments, state.comments),
    rows: state.rows,
  };
};

// -----------------------------------------------------------------------------
// Columns
// -----------------------------------------------------------------------------

const nameOf = (column: Metadata.Column, number: number): string =>
  column.name ??
  (column.titleName === undefined ? `_col.${number}` : Url.encodeName(column.titleName));

const annotateColumn = (
  column: Metadata.Column,
  number: number,
  sourceNumber: Option.Option<number>,
  inherited: ReadonlyArray<Metadata.Inherited>,
  tableDirection: Metadata.TableDirection,
): Column => {
  const inheritResult = Metadata.inherit(column.inherited, ...inherited);
  const direction = inheritResult.textDirection ?? 'inherit';
  return {
    number,
    sourceNumber,
    id: Option.fromNullishOr(column.id),
    name: nameOf(column, number),
    titles: column.titles,
    isVirtual: column.isVirtual,
    isSuppressed: column.isSuppressed,
    datatype: inheritResult.datatype ?? Datatype.string,
    default: inheritResult.default ?? '',
    lang: inheritResult.lang ?? 'und',
    null: inheritResult.null ?? [''],
    ordered: inheritResult.ordered ?? false,
    required: inheritResult.required ?? false,
    separator: Option.fromNullishOr(inheritResult.separator),
    textDirection: direction === 'inherit' ? tableDirection : direction,
    aboutUrl: Option.fromNullishOr(inheritResult.aboutUrl),
    propertyUrl: Option.fromNullishOr(inheritResult.propertyUrl),
    valueUrl: Option.fromNullishOr(inheritResult.valueUrl),
    common: column.common,
  };
};

// -----------------------------------------------------------------------------
// Cells
// -----------------------------------------------------------------------------

const keepsWhitespace = (base: string): boolean =>
  Array.contains(['string', 'json', 'xml', 'html', 'anyAtomicType'], Datatype.canonicalName(base));

const normalizeWhitespace = (value: string, base: string): string => {
  if (keepsWhitespace(base)) return value;
  const spaced = value.replace(/[\r\n\t]/g, ' ');
  return Datatype.canonicalName(base) === 'normalizedString'
    ? spaced
    : spaced.trim().replace(/ {2,}/g, ' ');
};

interface Parsed {
  readonly value: CellValue;
  readonly errors: ReadonlyArray<string>;
}

interface ParsedItem {
  readonly value: Option.Option<Datatype.Value>;
  readonly errors: ReadonlyArray<string>;
}

const parseItem = (text: string, column: Column): ParsedItem => {
  const columnDefault = text === '' ? column.default : text;
  if (Array.contains(column.null, columnDefault)) return { value: Option.none(), errors: [] };
  const language = Option.some(column.lang);
  return Result.match(Datatype.parse(columnDefault, column.datatype, language), {
    onSuccess: (value) => ({ value: Option.some(value), errors: [] }),
    onFailure: (errors) => ({
      value: Option.some(
        Datatype.stringValue(
          columnDefault,
          Datatype.canonicalName(column.datatype.base) === 'string' ? language : Option.none(),
        ),
      ),
      errors,
    }),
  });
};

/**
 * Parses a cell's string value with its column (Tabular Data Model §Parsing
 * Cells): whitespace normalization, `default`, `null`, `separator` lists,
 * the datatype and its constraints, and `required`.
 *
 * @since 0.1.0
 * @category parsing
 */
export const parseCell = (stringValue: string, column: Column): Parsed => {
  const base = column.datatype.base;
  const normalized = normalizeWhitespace(stringValue, base);
  const columnDefault = normalized === '' ? column.default : normalized;
  const required = (value: CellValue, errors: ReadonlyArray<string>): Parsed => ({
    value,
    errors:
      column.required && CellValue.$is('Null')(value)
        ? Array.append(errors, 'a required cell is null')
        : errors,
  });
  return Option.match(column.separator, {
    onNone: () => {
      const item = parseItem(columnDefault, column);
      return required(
        Option.match(item.value, {
          onNone: () => nullValue,
          onSome: (value) => CellValue.Single({ value }),
        }),
        item.errors,
      );
    },
    onSome: (separator) => {
      if (columnDefault === '')
        return {
          value: CellValue.List({ values: [] }),
          errors: column.required ? ['a required cell is empty'] : [],
        };
      if (Array.contains(column.null, columnDefault)) return required(nullValue, []);
      const strip = !Array.contains(['string', 'anyAtomicType'], Datatype.canonicalName(base));
      const items = Array.map(columnDefault.split(separator), (part) =>
        parseItem(strip ? part.trim() : part, column),
      );
      return {
        value: CellValue.List({ values: Array.getSomes(Array.map(items, (item) => item.value)) }),
        errors: Array.flatMap(items, (item) => item.errors),
      };
    },
  });
};

const templateValue = (value: CellValue): Option.Option<UriTemplate.Value> =>
  CellValue.$match(value, {
    Null: () => Option.none(),
    Single: ({ value: innerValue }) => Option.some(innerValue.lexical),
    List: ({ values }) => Option.some(Array.map(values, (innerValue) => innerValue.lexical)),
  });

const expandTemplate = (
  template: string,
  variables: Readonly<Record<string, UriTemplate.Value>>,
  tableUrl: string,
): string => {
  const expanded = UriTemplate.expand(template, variables);
  return Url.resolve(
    Option.getOrElse(Vocab.expandPrefixed(expanded), () => expanded),
    tableUrl,
  );
};

// -----------------------------------------------------------------------------
// Annotating a table
// -----------------------------------------------------------------------------

/**
 * Options for annotating tables.
 *
 * @since 0.1.0
 * @category models
 */
export interface Options {
  /**
   * Validate (default `false`): metadata incompatible with the data and
   * invalid cells are errors rather than warnings, and primary and foreign
   * keys are checked.
   */
  readonly validate?: boolean;
}

/**
 * An annotated table and the issues raised while annotating it.
 *
 * @since 0.1.0
 * @category models
 */
export interface Annotated {
  readonly table: Table;
  readonly issues: ReadonlyArray<Report.Issue>;
}

/**
 * Annotates one table of a group from its source: reads it with the table's
 * dialect, checks the metadata against the embedded metadata, and parses
 * every cell. Returns the annotated table and its issues.
 *
 * @since 0.1.0
 * @category annotating
 */
export const annotate = (
  group: Metadata.TableGroup,
  table: Metadata.Table,
  source: Source,
  options: Options = {},
): Annotated => {
  const validate = options.validate ?? false;
  const level = validate ? Report.error : Report.warning;
  const schema = Metadata.schemaOfTable(group, table);
  const dialect = Metadata.dialectOfTable(group, table);
  const tableInherited = Metadata.inherit(table.inherited, group.inherited);
  const schemaInherited = Option.match(schema, {
    onNone: () => ({}),
    onSome: (state) => state.inherited,
  });
  const lang = Metadata.inherit(schemaInherited, tableInherited).lang ?? 'und';
  const embedded = read(source, dialect, lang);
  const tableDirection = table.tableDirection ?? group.tableDirection ?? 'auto';
  const compatibility = Option.flatMap(schema, (state) =>
    Metadata.checkCompatible(state.columns, embedded.columns, validate),
  );
  const described = Option.match(schema, {
    onNone: () => embedded.columns,
    onSome: (state) => state.columns,
  });
  const real = Array.filter(described, (current) => !current.isVirtual);
  const virtual = Array.filter(described, (current) => current.isVirtual);
  const width = Math.max(Array.length(real), Array.length(embedded.columns));
  const inherited = [schemaInherited, table.inherited, group.inherited];
  const realColumns = Array.makeBy(width, (index) =>
    annotateColumn(
      real[index] ?? emptyColumn({}),
      index + 1,
      Option.some(dialect.skipColumns + index + 1),
      inherited,
      tableDirection,
    ),
  );
  const columns = Array.appendAll(
    realColumns,
    Array.map(virtual, (current, index) =>
      annotateColumn(current, width + index + 1, Option.none(), inherited, tableDirection),
    ),
  );
  const rowTitles = Option.getOrElse(
    Option.flatMap(schema, (state) => Option.fromNullishOr(state.rowTitles)),
    () => [],
  );
  const issues: Array<Report.Issue> = Array.fromOption(
    Option.map(compatibility, (message) => level(message, { table: table.url })),
  );
  const rows = Array.map(embedded.rows, ({ sourceNumber, cells }, index): Row => {
    const parsed = Array.map(columns, (column, position) =>
      parseCell(column.isVirtual ? '' : (cells[position] ?? ''), column),
    );
    const variables: Record<string, UriTemplate.Value> = Record.fromEntries(
      Array.flatMap(columns, (column, position) =>
        Array.fromOption(
          Option.map(
            templateValue(parsed[position]?.value ?? nullValue),
            (value) => [column.name, value] as const,
          ),
        ),
      ),
    );
    const annotated = Array.map(columns, (column, position): Cell => {
      const parsedEntry = parsed[position] ?? { value: nullValue, errors: [] };
      const vars = {
        ...variables,
        _column: String(column.number),
        _sourceColumn: String(Option.getOrElse(column.sourceNumber, () => column.number)),
        _row: String(index + 1),
        _sourceRow: String(sourceNumber),
        _name: Url.decodeName(column.name),
      };
      const expand = (option: Option.Option<string>) =>
        Option.map(option, (template) => expandTemplate(template, vars, table.url));
      Array.forEach(parsedEntry.errors, (message) =>
        issues.push(
          level(`${column.name}: ${message}`, {
            table: table.url,
            row: sourceNumber,
            column: Option.getOrElse(column.sourceNumber, () => column.number),
          }),
        ),
      );
      return {
        column: position,
        stringValue: column.isVirtual ? '' : (cells[position] ?? ''),
        value: parsedEntry.value,
        errors: parsedEntry.errors,
        aboutUrl: expand(column.aboutUrl),
        propertyUrl: expand(column.propertyUrl),
        valueUrl:
          CellValue.$is('Null')(parsedEntry.value) && !column.isVirtual
            ? Option.none()
            : expand(column.valueUrl),
        ordered: column.ordered,
        textDirection: column.textDirection,
      };
    });
    const titles = Array.flatMap(rowTitles, (name) =>
      Option.match(
        Array.findFirstIndex(columns, (column) => column.name === name),
        {
          onNone: () => [],
          onSome: (position) =>
            CellValue.$match(annotated[position]?.value ?? nullValue, {
              Null: () => [],
              Single: ({ value }) => [value],
              List: ({ values }) => values,
            }),
        },
      ),
    );
    return { number: index + 1, sourceNumber, cells: annotated, titles };
  });
  const common = Array.isReadonlyArrayNonEmpty(embedded.comments)
    ? {
        ...table.common,
        'rdfs:comment': Array.appendAll(
          Array.ensure(table.common['rdfs:comment'] ?? []),
          Array.map(embedded.comments, (comment): Schema.Json => ({ '@value': comment })),
        ),
      }
    : table.common;
  return {
    table: {
      url: table.url,
      id: Option.fromNullishOr(table.id),
      schemaId: Option.flatMap(schema, (state) => Option.fromNullishOr(state.id)),
      isSuppressed: table.isSuppressed,
      tableDirection,
      dialect,
      notes: table.notes,
      common,
      columns,
      rows,
      primaryKey: Option.getOrElse(
        Option.flatMap(schema, (state) => Option.fromNullishOr(state.primaryKey)),
        () => [],
      ),
      foreignKeys: Option.match(schema, { onNone: () => [], onSome: (state) => state.foreignKeys }),
      transformations: Array.appendAll(table.transformations, group.transformations),
    },
    issues,
  };
};

// -----------------------------------------------------------------------------
// Keys
// -----------------------------------------------------------------------------

const keyOf = (row: Row, indexes: ReadonlyArray<number>): string =>
  Array.join(
    Array.map(indexes, (index) =>
      CellValue.$match(row.cells[index]?.value ?? nullValue, {
        Null: () => '\u0000',
        Single: ({ value }) => value.lexical,
        List: ({ values }) =>
          Array.join(
            Array.map(values, (value) => value.lexical),
            '\u0001',
          ),
      }),
    ),
    '\u0002',
  );

const indexesOf = (
  table: Table,
  names: ReadonlyArray<string>,
): Option.Option<ReadonlyArray<number>> =>
  Option.all(
    Array.map(names, (name) =>
      Array.findFirstIndex(table.columns, (column) => column.name === name),
    ),
  );

const countKeys = (table: Table, indexes: ReadonlyArray<number>): HashMap.HashMap<string, number> =>
  Array.reduce(table.rows, HashMap.empty<string, number>(), (map, row) => {
    const key = keyOf(row, indexes);
    return HashMap.set(map, key, Option.getOrElse(HashMap.get(map, key), () => 0) + 1);
  });

/**
 * Finds the table a foreign key references: by `resource` URL or by
 * `schemaReference` (exactly one table must use that schema).
 *
 * @since 0.1.0
 * @category keys
 */
export const referencedTable = (
  tables: ReadonlyArray<Table>,
  reference: Metadata.Reference,
): Option.Option<Table> => {
  if (reference.resource !== undefined) {
    const url = Url.normalize(reference.resource);
    return Array.findFirst(tables, (table) => Url.normalize(table.url) === url);
  }
  const schema = reference.schemaReference;
  const matching = Array.filter(tables, (table) =>
    Option.exists(table.schemaId, (id) => id === schema),
  );
  return Array.length(matching) === 1 ? Array.head(matching) : Option.none();
};

/**
 * Checks that every foreign key of a group references an existing table and
 * columns, returning the errors (these stop processing).
 *
 * @since 0.1.0
 * @category keys
 */
export const checkForeignKeyTargets = (tables: ReadonlyArray<Table>): ReadonlyArray<string> =>
  Array.flatMap(tables, (table) =>
    Array.flatMap(table.foreignKeys, (fk) =>
      Option.match(referencedTable(tables, fk.reference), {
        onNone: () => [`${table.url}: a foreign key references a table that is not in the group`],
        onSome: (target) =>
          Option.isSome(indexesOf(target, fk.reference.columnReference))
            ? []
            : [`${table.url}: a foreign key references a column that is not in ${target.url}`],
      }),
    ),
  );

/**
 * Validates the primary keys and foreign keys of a group's tables: each row's
 * primary key is unique, and each row's foreign keys reference exactly one
 * row.
 *
 * @since 0.1.0
 * @category keys
 */
export const validateKeys = (tables: ReadonlyArray<Table>): ReadonlyArray<Report.Issue> => {
  const primary = Array.flatMap(tables, (table) =>
    Option.match(indexesOf(table, table.primaryKey), {
      onNone: () => [],
      onSome: (indexes) => {
        if (!Array.isReadonlyArrayNonEmpty(indexes)) return [];
        const counts = countKeys(table, indexes);
        return Array.flatMap(table.rows, (row) =>
          Option.getOrElse(HashMap.get(counts, keyOf(row, indexes)), () => 0) > 1
            ? [Report.error('duplicate primary key', { table: table.url, row: row.sourceNumber })]
            : [],
        );
      },
    }),
  );
  const foreign = Array.flatMap(tables, (table) =>
    Array.flatMap(table.foreignKeys, (fk) =>
      Option.match(
        Option.all([
          indexesOf(table, fk.columnReference),
          Option.flatMap(referencedTable(tables, fk.reference), (target) =>
            Option.map(
              indexesOf(target, fk.reference.columnReference),
              (ix) => [target, ix] as const,
            ),
          ),
        ]),
        {
          onNone: () => [],
          onSome: ([indexes, [target, targetIndexes]]) => {
            const counts = countKeys(target, targetIndexes);
            return Array.flatMap(table.rows, (row) => {
              const orElse = Option.getOrElse(HashMap.get(counts, keyOf(row, indexes)), () => 0);
              return orElse === 1
                ? []
                : [
                    Report.error(
                      orElse === 0
                        ? `foreign key references no row of ${target.url}`
                        : `foreign key references ${orElse} rows of ${target.url}`,
                      { table: table.url, row: row.sourceNumber },
                    ),
                  ];
            });
          },
        },
      ),
    ),
  );
  return Array.appendAll(primary, foreign);
};

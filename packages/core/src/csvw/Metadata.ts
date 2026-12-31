/**
 * CSVW metadata documents (Metadata Vocabulary for Tabular Data): the
 * normalized description model as Effect `Schema`s (table groups, tables,
 * schemas, columns, dialects, foreign keys, transformations), and decoding a
 * JSON-LD metadata document with its fixed `http://www.w3.org/ns/csvw`
 * context into that model — validating every property, warning about and
 * dropping invalid values, failing on errors, and normalizing per §Normalization
 * (absolute URLs, natural-language and common properties, referenced schemas
 * and dialects fetched and inlined).
 *
 * @since 0.1.0
 */
import { LanguageTag } from '../index.ts';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as Datatype from './Datatype.ts';
import * as Report from './Report.ts';
import * as Json from './internal/json.ts';
import { optional } from './internal/object.ts';
import * as Url from './internal/url.ts';
import * as Vocab from './internal/vocab.ts';

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * A metadata document that cannot be used: invalid JSON, an invalid
 * `@context`, a missing required property, or a value the specification
 * says is an error (processing stops).
 *
 * @since 0.1.0
 * @category errors
 */
export class MetadataError extends Schema.TaggedError<
  MetadataError,
  { readonly brand: unique symbol }
>()('MetadataError', {
  message: Schema.String,
  url: Schema.optional(Schema.String),
}) {}

// -----------------------------------------------------------------------------
// Model
// -----------------------------------------------------------------------------

/**
 * A natural-language property's value: language tags (`und` when unknown)
 * mapped to strings.
 *
 * @since 0.1.0
 * @category models
 */
export const LanguageMap = Schema.Record(Schema.String, Schema.Array(Schema.String));

/**
 * @since 0.1.0
 * @category models
 */
export type LanguageMap = typeof LanguageMap.Type;

/**
 * Common properties and notes in normalized form: prefixed names or absolute
 * URLs mapped to JSON-LD values.
 *
 * @since 0.1.0
 * @category models
 */
export const CommonProperties = Schema.Record(Schema.String, Schema.Json);

/**
 * @since 0.1.0
 * @category models
 */
export type CommonProperties = typeof CommonProperties.Type;

/**
 * The text direction of cells.
 *
 * @since 0.1.0
 * @category models
 */
export const TextDirection = Schema.Literals(['ltr', 'rtl', 'auto', 'inherit']);

/**
 * @since 0.1.0
 * @category models
 */
export type TextDirection = typeof TextDirection.Type;

/**
 * The direction of a table's columns.
 *
 * @since 0.1.0
 * @category models
 */
export const TableDirection = Schema.Literals(['ltr', 'rtl', 'auto']);

/**
 * @since 0.1.0
 * @category models
 */
export type TableDirection = typeof TableDirection.Type;

/**
 * The inherited properties of a description (§Inherited Properties), set
 * where they were specified; a column inherits each unset one from its
 * schema, table and table group.
 *
 * @since 0.1.0
 * @category models
 */
export const Inherited = Schema.Struct({
  aboutUrl: Schema.optional(Schema.String),
  datatype: Schema.optional(Datatype.Datatype),
  default: Schema.optional(Schema.String),
  lang: Schema.optional(Schema.String),
  null: Schema.optional(Schema.Array(Schema.String)),
  ordered: Schema.optional(Schema.Boolean),
  propertyUrl: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
  separator: Schema.optional(Schema.NullOr(Schema.String)),
  textDirection: Schema.optional(TextDirection),
  valueUrl: Schema.optional(Schema.String),
});

/**
 * @since 0.1.0
 * @category models
 */
export type Inherited = typeof Inherited.Type;

/**
 * A column description.
 *
 * @since 0.1.0
 * @category models
 */
export const Column = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  /** The name derived from the first title in the metadata's default language. */
  titleName: Schema.optional(Schema.String),
  titles: LanguageMap,
  isVirtual: Schema.Boolean,
  isSuppressed: Schema.Boolean,
  inherited: Inherited,
  common: CommonProperties,
});

/**
 * @since 0.1.0
 * @category models
 */
export type Column = typeof Column.Type;

/**
 * The referenced side of a foreign key: a table by `resource` URL or by
 * `schemaReference`, and its columns.
 *
 * @since 0.1.0
 * @category models
 */
export const Reference = Schema.Struct({
  resource: Schema.optional(Schema.String),
  schemaReference: Schema.optional(Schema.String),
  columnReference: Schema.Array(Schema.String),
});

/**
 * @since 0.1.0
 * @category models
 */
export type Reference = typeof Reference.Type;

/**
 * A foreign key definition.
 *
 * @since 0.1.0
 * @category models
 */
export const ForeignKey = Schema.Struct({
  columnReference: Schema.Array(Schema.String),
  reference: Reference,
});

/**
 * @since 0.1.0
 * @category models
 */
export type ForeignKey = typeof ForeignKey.Type;

/**
 * A schema description (`tableSchema`).
 *
 * @since 0.1.0
 * @category models
 */
export const TableSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  columns: Schema.Array(Column),
  primaryKey: Schema.optional(Schema.Array(Schema.String)),
  rowTitles: Schema.optional(Schema.Array(Schema.String)),
  foreignKeys: Schema.Array(ForeignKey),
  inherited: Inherited,
  common: CommonProperties,
});

/**
 * @since 0.1.0
 * @category models
 */
export type TableSchema = typeof TableSchema.Type;

/**
 * The trim flag of a dialect.
 *
 * @since 0.1.0
 * @category models
 */
export const Trim = Schema.Literals(['true', 'false', 'start', 'end']);

/**
 * @since 0.1.0
 * @category models
 */
export type Trim = typeof Trim.Type;

/**
 * A dialect description with every flag resolved (`header` folded into
 * `headerRowCount`, `skipInitialSpace` into `trim`).
 *
 * @since 0.1.0
 * @category models
 */
export const Dialect = Schema.Struct({
  id: Schema.optional(Schema.String),
  commentPrefix: Schema.optional(Schema.String),
  delimiter: Schema.String,
  isDoubleQuoted: Schema.Boolean,
  encoding: Schema.String,
  headerRowCount: Schema.Int,
  lineTerminators: Schema.Array(Schema.String),
  quoteChar: Schema.NullOr(Schema.String),
  shouldSkipBlankRows: Schema.Boolean,
  skipColumns: Schema.Int,
  skipRows: Schema.Int,
  trim: Trim,
});

/**
 * @since 0.1.0
 * @category models
 */
export type Dialect = typeof Dialect.Type;

/**
 * The default dialect: UTF-8 CSV with one header row.
 *
 * @since 0.1.0
 * @category constructors
 */
export const defaultDialect: Dialect = {
  delimiter: ',',
  isDoubleQuoted: true,
  encoding: 'utf-8',
  headerRowCount: 1,
  lineTerminators: ['\r\n', '\n'],
  quoteChar: '"',
  shouldSkipBlankRows: false,
  skipColumns: 0,
  skipRows: 0,
  trim: 'true',
};

/**
 * A transformation definition.
 *
 * @since 0.1.0
 * @category models
 */
export const Transformation = Schema.Struct({
  id: Schema.optional(Schema.String),
  url: Schema.String,
  scriptFormat: Schema.String,
  targetFormat: Schema.String,
  source: Schema.optional(Schema.String),
  titles: LanguageMap,
  common: CommonProperties,
});

/**
 * @since 0.1.0
 * @category models
 */
export type Transformation = typeof Transformation.Type;

/**
 * A table description.
 *
 * @since 0.1.0
 * @category models
 */
export const Table = Schema.Struct({
  id: Schema.optional(Schema.String),
  url: Schema.String,
  dialect: Schema.optional(Dialect),
  notes: Schema.Array(Schema.Json),
  isSuppressed: Schema.Boolean,
  tableDirection: Schema.optional(TableDirection),
  tableSchema: Schema.optional(TableSchema),
  transformations: Schema.Array(Transformation),
  inherited: Inherited,
  common: CommonProperties,
});

/**
 * @since 0.1.0
 * @category models
 */
export type Table = typeof Table.Type;

/**
 * A table group description: the normalized form of every metadata document
 * (a table description is wrapped in a group of one).
 *
 * @since 0.1.0
 * @category models
 */
export const TableGroup = Schema.Struct({
  id: Schema.optional(Schema.String),
  tables: Schema.Array(Table),
  dialect: Schema.optional(Dialect),
  notes: Schema.Array(Schema.Json),
  tableDirection: Schema.optional(TableDirection),
  tableSchema: Schema.optional(TableSchema),
  transformations: Schema.Array(Transformation),
  inherited: Inherited,
  common: CommonProperties,
});

/**
 * @since 0.1.0
 * @category models
 */
export type TableGroup = typeof TableGroup.Type;

/**
 * A decoded metadata document and the warnings raised while decoding it.
 *
 * @since 0.1.0
 * @category models
 */
export interface Decoded {
  readonly group: TableGroup;
  readonly warnings: ReadonlyArray<Report.Issue>;
}

/**
 * Fetches the JSON document a `tableSchema` or `dialect` URL references.
 *
 * @since 0.1.0
 * @category models
 */
export type Fetch = (url: string) => Effect.Effect<string, MetadataError>;

// -----------------------------------------------------------------------------
// Decoding context
// -----------------------------------------------------------------------------

type Obj = Schema.JsonObject;

interface Ctx {
  readonly url: string;
  readonly base: string;
  readonly language: Option.Option<string>;
  readonly issues: Array<Report.Issue>;
}

const warn = (ctx: Ctx, message: string): void => {
  ctx.issues.push(Report.warning(message, { table: ctx.url }));
};

const error = (ctx: Ctx, message: string): void => {
  ctx.issues.push(Report.error(message, { table: ctx.url }));
};

const quote = Json.describe;

const CSVW_CONTEXT = 'http://www.w3.org/ns/csvw';

const inheritedKeys = [
  'aboutUrl',
  'datatype',
  'default',
  'lang',
  'null',
  'ordered',
  'propertyUrl',
  'required',
  'separator',
  'textDirection',
  'valueUrl',
] as const;

type Kind =
  | 'TableGroup'
  | 'Table'
  | 'Schema'
  | 'Column'
  | 'Dialect'
  | 'Template'
  | 'Datatype'
  | 'ForeignKey'
  | 'Reference';

const ownKeys: Readonly<Record<Kind, ReadonlyArray<string>>> = {
  TableGroup: [
    'tables',
    'dialect',
    'notes',
    'tableDirection',
    'tableSchema',
    'transformations',
    ...inheritedKeys,
  ],
  Table: [
    'url',
    'dialect',
    'notes',
    'suppressOutput',
    'tableDirection',
    'tableSchema',
    'transformations',
    ...inheritedKeys,
  ],
  Schema: ['columns', 'foreignKeys', 'primaryKey', 'rowTitles', ...inheritedKeys],
  Column: ['name', 'suppressOutput', 'titles', 'virtual', ...inheritedKeys],
  Dialect: [
    'commentPrefix',
    'delimiter',
    'doubleQuote',
    'encoding',
    'header',
    'headerRowCount',
    'lineTerminators',
    'quoteChar',
    'skipBlankRows',
    'skipColumns',
    'skipInitialSpace',
    'skipRows',
    'trim',
  ],
  Template: ['url', 'scriptFormat', 'targetFormat', 'source', 'titles'],
  Datatype: [
    'base',
    'format',
    'length',
    'minLength',
    'maxLength',
    'minimum',
    'maximum',
    'minInclusive',
    'maxInclusive',
    'minExclusive',
    'maxExclusive',
  ],
  ForeignKey: ['columnReference', 'reference'],
  Reference: ['resource', 'schemaReference', 'columnReference'],
};

const isCommonPropertyName = (key: string): boolean => key.includes(':');

const get = (obj: Obj, key: string): Option.Option<Schema.Json> => Json.get(obj, key);

/**
 * Checks the keys of a description object: `@id` (a link that must not be a
 * blank node), `@type` (must name the kind), warnings for properties that are
 * not defined for this kind, and errors for unknown keywords.
 */
const checkKeys = (obj: Obj, kind: Kind, ctx: Ctx): void => {
  const strict = kind === 'ForeignKey' || kind === 'Reference';
  Array.forEach(Json.keys(obj), (key) => {
    if (key === '@id') {
      const id = obj[key];
      if (Predicate.isString(id) && id.startsWith('_:'))
        error(ctx, `${kind} @id ${quote(id)} must not be a blank node`);
      else if (!Predicate.isString(id)) warn(ctx, `${kind} @id must be a string`);
      return;
    }
    if (key === '@type') {
      if (obj[key] !== kind) error(ctx, `${kind} @type must be "${kind}"`);
      return;
    }
    if (key === '@context') return;
    if (key.startsWith('@')) {
      error(ctx, `${kind} must not use the keyword ${key}`);
      return;
    }
    if (Array.contains(ownKeys[kind], key)) return;
    if (isCommonPropertyName(key) && !strict) return;
    if (strict) error(ctx, `${kind} must not have the property ${key}`);
    else warn(ctx, `${kind} has an unknown property ${key}`);
  });
};

const idOf = (obj: Obj, ctx: Ctx): Option.Option<string> =>
  Option.flatMap(get(obj, '@id'), (id) =>
    Predicate.isString(id)
      ? id.startsWith('_:')
        ? Option.none()
        : Option.some(Url.resolve(Vocab.expand(id), ctx.base))
      : Option.some(Url.resolve('', ctx.base)),
  );

// -----------------------------------------------------------------------------
// Property value checks
// -----------------------------------------------------------------------------

const booleanProperty = (obj: Obj, key: string, ctx: Ctx): Option.Option<boolean> =>
  Option.flatMap(get(obj, key), (value) => {
    if (Predicate.isBoolean(value)) return Option.some(value);
    warn(ctx, `${key} must be a boolean, not ${quote(value)}`);
    return Option.none();
  });

const stringProperty = (obj: Obj, key: string, ctx: Ctx): Option.Option<string> =>
  Option.flatMap(get(obj, key), (value) => {
    if (Predicate.isString(value)) return Option.some(value);
    warn(ctx, `${key} must be a string, not ${quote(value)}`);
    return Option.none();
  });

const nonNegativeInteger = (obj: Obj, key: string, ctx: Ctx): Option.Option<number> =>
  Option.flatMap(get(obj, key), (value) => {
    if (Predicate.isNumber(value) && Number.isInteger(value) && value >= 0)
      return Option.some(value);
    warn(ctx, `${key} must be a non-negative integer, not ${quote(value)}`);
    return Option.none();
  });

const linkProperty = (obj: Obj, key: string, ctx: Ctx): Option.Option<string> =>
  Option.map(get(obj, key), (value) => {
    if (Predicate.isString(value)) return Url.resolve(value, ctx.base);
    warn(ctx, `${key} must be a string, not ${quote(value)}`);
    return Url.resolve('', ctx.base);
  });

const templateProperty = (obj: Obj, key: string, ctx: Ctx): Option.Option<string> =>
  Option.map(get(obj, key), (value) => {
    if (Predicate.isString(value)) return value;
    warn(ctx, `${key} must be a URI template string, not ${quote(value)}`);
    return '';
  });

const isLanguageTag = (tag: string): boolean => LanguageTag.isWellFormed(tag);

/** A natural-language property (§Natural Language Properties). */
const naturalLanguage = (value: Schema.Json, key: string, ctx: Ctx): LanguageMap => {
  const lang = Option.getOrElse(ctx.language, () => 'und');
  const strings = (vs: Schema.JsonArray): ReadonlyArray<string> =>
    Array.filter(vs, (innerValue): innerValue is string => {
      if (Predicate.isString(innerValue)) return true;
      warn(ctx, `${key} values must be strings, not ${quote(innerValue)}`);
      return false;
    });
  if (Predicate.isString(value)) return { [lang]: [value] };
  if (Json.isArray(value))
    return Array.isReadonlyArrayNonEmpty(value) ? { [lang]: strings(value) } : {};
  if (Json.isObject(value))
    return Record.fromEntries(
      Array.flatMap(Json.entries(value), ([tag, innerValue]) => {
        if (!isLanguageTag(tag)) {
          warn(ctx, `${key} has an invalid language tag ${quote(tag)}`);
          return [];
        }
        if (Predicate.isString(innerValue)) return [[tag, [innerValue]] as const];
        if (Json.isArray(innerValue)) return [[tag, strings(innerValue)] as const];
        warn(ctx, `${key} values must be strings, not ${quote(innerValue)}`);
        return [];
      }),
    );
  warn(ctx, `${key} must be a string, array or language map, not ${quote(value)}`);
  return {};
};

const columnReference = (
  obj: Obj,
  key: string,
  ctx: Ctx,
  required: boolean,
): Option.Option<ReadonlyArray<string>> =>
  Option.flatMap(get(obj, key), (value) => {
    const refs = Predicate.isString(value)
      ? Option.some([value])
      : Json.isArray(value) &&
          Array.isReadonlyArrayNonEmpty(value) &&
          Array.every(value, Predicate.isString)
        ? Option.some(Array.filter(value, Predicate.isString))
        : Option.none();
    if (Option.isNone(refs)) {
      if (required) error(ctx, `${key} must be a column name or a non-empty array of them`);
      else warn(ctx, `${key} must be a column name or a non-empty array of them`);
    }
    return refs;
  });

// -----------------------------------------------------------------------------
// Common properties (§Values of Common Properties, §Normalization)
// -----------------------------------------------------------------------------

const legitimateTypes = [
  'TableGroup',
  'Table',
  'Schema',
  'Column',
  'Dialect',
  'Template',
  'Datatype',
];

const isValidType = (text: string, valueType: boolean): boolean =>
  !text.startsWith('_:') &&
  ((valueType ? Datatype.isBuiltIn(text) : Array.contains(legitimateTypes, text)) ||
    Record.has(Vocab.terms, text) ||
    Option.isSome(Vocab.expandPrefixed(text)) ||
    (Vocab.isAbsoluteUrl(text) && !text.includes(' ')));

const normalizeCommon = (value: Schema.Json, ctx: Ctx): Schema.Json => {
  if (Json.isArray(value))
    return Array.map(value, (innerValue) => normalizeCommon(innerValue, ctx));
  if (Predicate.isString(value))
    return Option.match(ctx.language, {
      onNone: () => ({ '@value': value }),
      onSome: (language) => ({ '@value': value, '@language': language }),
    });
  if (!Json.isObject(value)) return value;
  if (Json.has(value, '@value')) {
    const valueEntry = value['@value'];
    const extra = Array.filter(
      Json.keys(value),
      (key) => !Array.contains(['@value', '@type', '@language'], key),
    );
    if (Array.isReadonlyArrayNonEmpty(extra))
      error(ctx, `a value object must not have the properties ${Array.join(extra, ', ')}`);
    if (Json.has(value, '@type') && Json.has(value, '@language'))
      error(ctx, 'a value object must not have both @type and @language');
    if (!(
      Predicate.isString(valueEntry) ||
      Predicate.isNumber(valueEntry) ||
      Predicate.isBoolean(valueEntry)
    ))
      error(ctx, '@value must be a string, number or boolean');
    Option.map(get(value, '@type'), (target) => {
      if (!Predicate.isString(target) || !isValidType(target, true))
        error(ctx, `invalid value @type ${quote(target)}`);
    });
    Option.map(get(value, '@language'), (item) => {
      if (!(Predicate.isNull(item) || (Predicate.isString(item) && isLanguageTag(item))))
        error(ctx, `invalid @language ${quote(item)}`);
    });
    return value;
  }
  return Record.fromEntries(
    Array.map(Json.entries(value), ([key, innerValue]): readonly [string, Schema.Json] => {
      if (key === '@id') {
        if (!Predicate.isString(innerValue)) {
          error(ctx, '@id must be a string');
          return [key, innerValue];
        }
        if (innerValue.startsWith('_:'))
          error(ctx, `@id ${quote(innerValue)} must not be a blank node`);
        return [key, Url.resolve(Vocab.expand(innerValue), ctx.base)];
      }
      if (key === '@type') {
        const types = Json.isArray(innerValue) ? innerValue : [innerValue];
        Array.forEach(types, (type) => {
          if (!Predicate.isString(type) || !isValidType(type, false))
            error(ctx, `invalid node @type ${quote(type)}`);
        });
        return [key, innerValue];
      }
      if (key === '@language') error(ctx, '@language must only be used with @value');
      else if (key === '@context') error(ctx, 'a metadata document must not add a new @context');
      else if (key === '@list' || key === '@set') error(ctx, `${key} must not be used`);
      else if (key.startsWith('@')) error(ctx, `unknown keyword ${key}`);
      return [key, normalizeCommon(innerValue, ctx)];
    }),
  );
};

/** The common properties of a description object. */
const commonProperties = (obj: Obj, ctx: Ctx): CommonProperties =>
  Record.fromEntries(
    Array.map(
      Array.filter(Json.entries(obj), ([key]) => isCommonPropertyName(key) && !key.startsWith('@')),
      ([key, value]) => [key, normalizeCommon(value, ctx)] as const,
    ),
  );

const notesOf = (obj: Obj, ctx: Ctx): ReadonlyArray<Schema.Json> =>
  Option.match(get(obj, 'notes'), {
    onNone: () => [],
    onSome: (value) => {
      if (Json.isArray(value)) return Array.map(value, (node) => normalizeCommon(node, ctx));
      warn(ctx, 'notes must be an array');
      return [];
    },
  });

// -----------------------------------------------------------------------------
// Datatypes
// -----------------------------------------------------------------------------

const bound = (obj: Obj, key: string, base: string, ctx: Ctx): Option.Option<Datatype.Bound> =>
  Option.flatMap(get(obj, key), (value) => {
    if (Predicate.isNumber(value) || Predicate.isString(value)) {
      if (Option.isNone(Datatype.boundKey(value, base)))
        error(ctx, `${key} ${quote(value)} is not a valid ${base}`);
      return Option.some(value);
    }
    warn(ctx, `${key} must be a number or string`);
    return Option.none();
  });

const sameBound = (first: Datatype.Bound, second: Datatype.Bound, base: string): boolean =>
  Option.makeEquivalence((left: number, right: number) => left === right)(
    Datatype.boundKey(first, base),
    Datatype.boundKey(second, base),
  );

/** Whether both values are present and satisfy `f`. */
const both = <A>(
  firstOption: Option.Option<A>,
  secondOption: Option.Option<A>,
  transform: (x: A, y: A) => boolean,
): boolean =>
  Option.exists(Option.all([firstOption, secondOption]), ([item, other]) => transform(item, other));

const of = Option.fromNullishOr;

/** Whether bound `left` is below bound `right` (`strict`) or at most `right`, in `base`'s value space. */
const below =
  (base: string, strict: boolean) =>
  (left: Datatype.Bound, right: Datatype.Bound): boolean =>
    Option.exists(
      Option.all([Datatype.boundKey(left, base), Datatype.boundKey(right, base)]),
      ([xValue, yValue]) => (strict ? xValue < yValue : xValue <= yValue),
    );

const hasLength = (data: Datatype.Datatype): boolean =>
  data.length !== undefined || data.minLength !== undefined || data.maxLength !== undefined;

const hasBounds = (data: Datatype.Datatype): boolean =>
  data.minInclusive !== undefined ||
  data.maxInclusive !== undefined ||
  data.minExclusive !== undefined ||
  data.maxExclusive !== undefined;

const lengthApplies = (base: string): boolean =>
  Datatype.isString(base) || Datatype.isBinary(base) || base === 'anyAtomicType';

const boundsApply = (base: string): boolean =>
  Datatype.isNumeric(base) || Datatype.isDateTime(base) || Datatype.isDuration(base);

/** The datatype constraint combinations that are errors (§Derived Datatypes). */
const datatypeRules: ReadonlyArray<
  readonly [(d: Datatype.Datatype) => boolean, (d: Datatype.Datatype) => string]
> = [
  [
    (data) => both(of(data.length), of(data.minLength), (length, size) => length < size),
    () => 'length is less than minLength',
  ],
  [
    (data) => both(of(data.length), of(data.maxLength), (length, size) => length > size),
    () => 'length is greater than maxLength',
  ],
  [
    (data) => both(of(data.minLength), of(data.maxLength), (length, size) => length > size),
    () => 'minLength is greater than maxLength',
  ],
  [
    (data) => hasLength(data) && !lengthApplies(data.base),
    (data) => `length constraints do not apply to ${data.base}`,
  ],
  [
    (data) => hasBounds(data) && !boundsApply(data.base),
    (data) => `value constraints do not apply to ${data.base}`,
  ],
  [
    (data) => both(of(data.minInclusive), of(data.minExclusive), () => true),
    () => 'minInclusive and minExclusive must not both be specified',
  ],
  [
    (data) => both(of(data.maxInclusive), of(data.maxExclusive), () => true),
    () => 'maxInclusive and maxExclusive must not both be specified',
  ],
  [
    (data) => both(of(data.maxInclusive), of(data.minInclusive), below(data.base, true)),
    () => 'maxInclusive is less than minInclusive',
  ],
  [
    (data) => both(of(data.maxExclusive), of(data.minInclusive), below(data.base, false)),
    () => 'maxExclusive is not greater than minInclusive',
  ],
  [
    (data) => both(of(data.maxExclusive), of(data.minExclusive), below(data.base, true)),
    () => 'maxExclusive is less than minExclusive',
  ],
  [
    (data) => both(of(data.maxInclusive), of(data.minExclusive), below(data.base, false)),
    () => 'maxInclusive is not greater than minExclusive',
  ],
];

const checkDatatype = (data: Datatype.Datatype, ctx: Ctx): void =>
  Array.forEach(datatypeRules, ([violated, message]) => {
    if (violated(data)) error(ctx, message(data));
  });

const datatypeObject = (obj: Obj, ctx: Ctx): Datatype.Datatype => {
  checkKeys(obj, 'Datatype', ctx);
  const id = idOf(obj, ctx);
  if (Option.isSome(id) && Option.isSome(Datatype.fromIri(id.value))) {
    if (Array.some(Json.keys(obj), (key) => key !== '@id' && key !== '@type'))
      error(ctx, `a datatype with the built-in @id ${id.value} must not have other properties`);
  }
  const base = Option.getOrElse(
    Option.flatMap(stringProperty(obj, 'base', ctx), (right) => {
      if (Datatype.isBuiltIn(right)) return Option.some(right);
      warn(ctx, `base ${quote(right)} is not a built-in datatype`);
      return Option.some('string');
    }),
    () => 'string',
  );
  const format = Option.flatMap(
    get(obj, 'format'),
    (field): Option.Option<string | Datatype.NumericFormat> => {
      const candidate = Predicate.isString(field)
        ? Option.some<string | Datatype.NumericFormat>(field)
        : Json.isObject(field) && Datatype.isNumeric(base)
          ? Option.some<string | Datatype.NumericFormat>({
              ...optional('decimalChar', stringProperty(field, 'decimalChar', ctx)),
              ...optional('groupChar', stringProperty(field, 'groupChar', ctx)),
              ...optional('pattern', stringProperty(field, 'pattern', ctx)),
            })
          : Option.none();
      if (Option.isNone(candidate)) {
        warn(ctx, `invalid format for a ${base} datatype`);
        return Option.none();
      }
      return Option.match(Datatype.checkFormat(base, candidate.value), {
        onNone: () => candidate,
        onSome: (message) => {
          warn(ctx, message);
          return Option.none();
        },
      });
    },
  );
  const minimum = bound(obj, 'minimum', base, ctx);
  const maximum = bound(obj, 'maximum', base, ctx);
  const minInclusive = bound(obj, 'minInclusive', base, ctx);
  const maxInclusive = bound(obj, 'maxInclusive', base, ctx);
  if (
    Option.isSome(minimum) &&
    Option.isSome(minInclusive) &&
    !sameBound(minimum.value, minInclusive.value, base)
  )
    error(ctx, 'minimum and minInclusive differ');
  if (
    Option.isSome(maximum) &&
    Option.isSome(maxInclusive) &&
    !sameBound(maximum.value, maxInclusive.value, base)
  )
    error(ctx, 'maximum and maxInclusive differ');
  const datatype: Datatype.Datatype = {
    base,
    ...optional('id', id),
    ...optional('format', format),
    ...optional('length', nonNegativeInteger(obj, 'length', ctx)),
    ...optional('minLength', nonNegativeInteger(obj, 'minLength', ctx)),
    ...optional('maxLength', nonNegativeInteger(obj, 'maxLength', ctx)),
    ...optional(
      'minInclusive',
      Option.orElse(minInclusive, () => minimum),
    ),
    ...optional(
      'maxInclusive',
      Option.orElse(maxInclusive, () => maximum),
    ),
    ...optional('minExclusive', bound(obj, 'minExclusive', base, ctx)),
    ...optional('maxExclusive', bound(obj, 'maxExclusive', base, ctx)),
    common: commonProperties(obj, ctx),
  };
  checkDatatype(datatype, ctx);
  return datatype;
};

const datatypeProperty = (value: Schema.Json, ctx: Ctx): Option.Option<Datatype.Datatype> => {
  if (Predicate.isString(value)) {
    if (Datatype.isBuiltIn(value)) return Option.some({ base: value, common: {} });
    warn(ctx, `datatype ${quote(value)} is not a built-in datatype`);
    return Option.some(Datatype.string);
  }
  if (Json.isObject(value)) return Option.some(datatypeObject(value, ctx));
  warn(ctx, `datatype must be a string or object, not ${quote(value)}`);
  return Option.some(Datatype.string);
};

// -----------------------------------------------------------------------------
// Inherited properties
// -----------------------------------------------------------------------------

/** A `separator`: a string, or `null` for none (overriding an inherited one). */
type Separator = Exclude<Inherited['separator'], undefined>;

const inheritedOf = (obj: Obj, ctx: Ctx): Inherited => {
  const nulls = Option.flatMap(get(obj, 'null'), (value): Option.Option<ReadonlyArray<string>> => {
    if (Predicate.isString(value)) return Option.some([value]);
    if (Json.isArray(value)) {
      const strings = Array.filter(value, Predicate.isString);
      if (Array.length(strings) !== Array.length(value)) warn(ctx, 'null values must be strings');
      return Option.some(strings);
    }
    warn(ctx, `null must be a string or array of strings, not ${quote(value)}`);
    return Option.some(['']);
  });
  const lang = Option.flatMap(stringProperty(obj, 'lang', ctx), (line) => {
    if (isLanguageTag(line)) return Option.some(line);
    warn(ctx, `lang ${quote(line)} is not a valid language tag`);
    return Option.some('und');
  });
  const separator = Option.flatMap(get(obj, 'separator'), (value): Option.Option<Separator> => {
    if (Predicate.isString(value) || Predicate.isNull(value)) return Option.some(value);
    warn(ctx, `separator must be a string or null, not ${quote(value)}`);
    return Option.some(null);
  });
  const textDirection = Option.flatMap(
    get(obj, 'textDirection'),
    (value): Option.Option<TextDirection> => {
      if (value === 'ltr' || value === 'rtl' || value === 'auto' || value === 'inherit')
        return Option.some(value);
      warn(ctx, `textDirection must be "ltr", "rtl", "auto" or "inherit", not ${quote(value)}`);
      return Option.some('inherit');
    },
  );
  const defaultValue = Option.flatMap(get(obj, 'default'), (value) => {
    if (Predicate.isString(value)) return Option.some(value);
    warn(ctx, `default must be a string, not ${quote(value)}`);
    return Option.some('');
  });
  const flag = (key: string) =>
    Option.flatMap(get(obj, key), (value) => {
      if (Predicate.isBoolean(value)) return Option.some(value);
      warn(ctx, `${key} must be a boolean, not ${quote(value)}`);
      return Option.some(false);
    });
  return {
    ...optional('aboutUrl', templateProperty(obj, 'aboutUrl', ctx)),
    ...optional(
      'datatype',
      Option.flatMap(get(obj, 'datatype'), (value) => datatypeProperty(value, ctx)),
    ),
    ...optional('default', defaultValue),
    ...optional('lang', lang),
    ...optional('null', nulls),
    ...optional('ordered', flag('ordered')),
    ...optional('propertyUrl', templateProperty(obj, 'propertyUrl', ctx)),
    ...optional('required', flag('required')),
    ...optional('separator', separator),
    ...optional('textDirection', textDirection),
    ...optional('valueUrl', templateProperty(obj, 'valueUrl', ctx)),
  };
};

// -----------------------------------------------------------------------------
// Columns and schemas
// -----------------------------------------------------------------------------

const COLUMN_NAME = /^(?:[A-Za-z0-9]|%[0-9A-Fa-f]{2})(?:[A-Za-z0-9_.]|%[0-9A-Fa-f]{2})*$/;

const columnOf = (obj: Obj, ctx: Ctx): Column => {
  checkKeys(obj, 'Column', ctx);
  const titles = Option.match(get(obj, 'titles'), {
    onNone: () => ({}),
    onSome: (value) => naturalLanguage(value, 'titles', ctx),
  });
  const name = Option.flatMap(get(obj, 'name'), (value) => {
    if (!Predicate.isString(value)) {
      warn(ctx, `column name must be a string, not ${quote(value)}`);
      return Option.none();
    }
    if (!COLUMN_NAME.test(value) || value.startsWith('_')) {
      warn(ctx, `invalid column name ${quote(value)}`);
      return Option.none();
    }
    return Option.some(value);
  });
  return {
    ...optional('id', idOf(obj, ctx)),
    ...optional('name', name),
    ...optional(
      'titleName',
      Option.flatMap(
        Record.get(
          titles,
          Option.getOrElse(ctx.language, () => 'und'),
        ),
        Array.head,
      ),
    ),
    titles,
    isVirtual: Option.getOrElse(booleanProperty(obj, 'virtual', ctx), () => false),
    isSuppressed: Option.getOrElse(booleanProperty(obj, 'suppressOutput', ctx), () => false),
    inherited: inheritedOf(obj, ctx),
    common: commonProperties(obj, ctx),
  };
};

const arrayProperty = (obj: Obj, key: string, ctx: Ctx): ReadonlyArray<Obj> =>
  Option.match(get(obj, key), {
    onNone: () => [],
    onSome: (value) => {
      if (!Json.isArray(value)) {
        warn(ctx, `${key} must be an array`);
        return [];
      }
      return Array.filter(value, (item): item is Obj => {
        if (Json.isObject(item)) return true;
        warn(ctx, `${key} items must be objects, not ${quote(item)}`);
        return false;
      });
    },
  });

const foreignKeyOf = (obj: Obj, ctx: Ctx): Option.Option<ForeignKey> => {
  checkKeys(obj, 'ForeignKey', ctx);
  const columns = columnReference(obj, 'columnReference', ctx, true);
  const reference = Option.flatMap(get(obj, 'reference'), (result): Option.Option<Reference> => {
    if (!Json.isObject(result)) {
      error(ctx, 'foreign key reference must be an object');
      return Option.none();
    }
    checkKeys(result, 'Reference', ctx);
    const resource = linkProperty(result, 'resource', ctx);
    const schemaReference = linkProperty(result, 'schemaReference', ctx);
    if (Option.isSome(resource) === Option.isSome(schemaReference))
      error(ctx, 'foreign key reference needs exactly one of resource and schemaReference');
    return Option.map(columnReference(result, 'columnReference', ctx, true), (cols) => ({
      ...optional('resource', resource),
      ...optional('schemaReference', schemaReference),
      columnReference: cols,
    }));
  });
  if (Option.isNone(reference) && !Json.has(obj, 'reference'))
    error(ctx, 'foreign key needs a reference');
  return Option.map(Option.all([columns, reference]), ([from, to]) => ({
    columnReference: from,
    reference: to,
  }));
};

const schemaOf = (obj: Obj, ctx: Ctx): TableSchema => {
  checkKeys(obj, 'Schema', ctx);
  const columns = Array.map(arrayProperty(obj, 'columns', ctx), (jsonObject) =>
    columnOf(jsonObject, ctx),
  );
  const names = Array.getSomes(Array.map(columns, (column) => Option.fromNullishOr(column.name)));
  if (Array.length(Array.dedupe(names)) !== Array.length(names))
    error(ctx, 'column names must be unique');
  const firstVirtual = Array.findFirstIndex(columns, (column) => column.isVirtual);
  if (
    Option.exists(firstVirtual, (index) =>
      Array.some(Array.drop(columns, index), (column) => !column.isVirtual),
    )
  )
    error(ctx, 'virtual columns must follow every non-virtual column');
  const references = (key: string) =>
    Option.flatMap(columnReference(obj, key, ctx, false), (refs) => {
      if (Array.every(refs, (ref) => Array.contains(names, ref))) return Option.some(refs);
      warn(ctx, `${key} references a column that does not exist`);
      return Option.none();
    });
  const foreignKeys = Array.getSomes(
    Array.map(arrayProperty(obj, 'foreignKeys', ctx), (fk) => foreignKeyOf(fk, ctx)),
  );
  Array.forEach(foreignKeys, (fk) => {
    if (!Array.every(fk.columnReference, (raw) => Array.contains(names, raw)))
      error(ctx, 'foreign key columnReference references a column that does not exist');
  });
  return {
    ...optional('id', idOf(obj, ctx)),
    columns,
    ...optional('primaryKey', references('primaryKey')),
    ...optional('rowTitles', references('rowTitles')),
    foreignKeys,
    inherited: inheritedOf(obj, ctx),
    common: commonProperties(obj, ctx),
  };
};

// -----------------------------------------------------------------------------
// Dialects and transformations
// -----------------------------------------------------------------------------

const isEncoding = (encoding: string): boolean =>
  Result.isSuccess(Result.try(() => new TextDecoder(encoding)));

const dialectOf = (obj: Obj, ctx: Ctx): Dialect => {
  checkKeys(obj, 'Dialect', ctx);
  const currentDefaultDialect = defaultDialect;
  const header = booleanProperty(obj, 'header', ctx);
  const headerRowCount = nonNegativeInteger(obj, 'headerRowCount', ctx);
  const skipInitialSpace = booleanProperty(obj, 'skipInitialSpace', ctx);
  const trim = Option.flatMap(get(obj, 'trim'), (value): Option.Option<Trim> => {
    if (Predicate.isBoolean(value)) return Option.some(value ? 'true' : 'false');
    if (value === 'true' || value === 'false' || value === 'start' || value === 'end')
      return Option.some(value);
    warn(ctx, `trim must be a boolean or "true", "false", "start" or "end", not ${quote(value)}`);
    return Option.none();
  });
  const quoteChar = Option.flatMap(
    get(obj, 'quoteChar'),
    (value): Option.Option<Dialect['quoteChar']> => {
      if (Predicate.isString(value) || Predicate.isNull(value)) return Option.some(value);
      warn(ctx, `quoteChar must be a string or null, not ${quote(value)}`);
      return Option.none();
    },
  );
  const lineTerminators = Option.flatMap(
    get(obj, 'lineTerminators'),
    (value): Option.Option<ReadonlyArray<string>> => {
      if (Predicate.isString(value)) return Option.some([value]);
      if (Json.isArray(value) && Array.every(value, Predicate.isString))
        return Option.some(Array.filter(value, Predicate.isString));
      warn(ctx, 'lineTerminators must be a string or an array of strings');
      return Option.none();
    },
  );
  const encoding = Option.flatMap(stringProperty(obj, 'encoding', ctx), (entry) => {
    if (isEncoding(entry)) return Option.some(entry);
    warn(ctx, `unknown encoding ${quote(entry)}`);
    return Option.none();
  });
  return {
    ...optional('id', idOf(obj, ctx)),
    ...optional('commentPrefix', stringProperty(obj, 'commentPrefix', ctx)),
    delimiter: Option.getOrElse(
      stringProperty(obj, 'delimiter', ctx),
      () => currentDefaultDialect.delimiter,
    ),
    isDoubleQuoted: Option.getOrElse(
      booleanProperty(obj, 'doubleQuote', ctx),
      () => currentDefaultDialect.isDoubleQuoted,
    ),
    encoding: Option.getOrElse(encoding, () => currentDefaultDialect.encoding),
    headerRowCount: Option.getOrElse(headerRowCount, () =>
      Option.getOrElse(
        Option.map(header, (h) => (h ? 1 : 0)),
        () => currentDefaultDialect.headerRowCount,
      ),
    ),
    lineTerminators: Option.getOrElse(lineTerminators, () => currentDefaultDialect.lineTerminators),
    quoteChar: Option.getOrElse(quoteChar, () => currentDefaultDialect.quoteChar),
    shouldSkipBlankRows: Option.getOrElse(
      booleanProperty(obj, 'skipBlankRows', ctx),
      () => currentDefaultDialect.shouldSkipBlankRows,
    ),
    skipColumns: Option.getOrElse(
      nonNegativeInteger(obj, 'skipColumns', ctx),
      () => currentDefaultDialect.skipColumns,
    ),
    skipRows: Option.getOrElse(
      nonNegativeInteger(obj, 'skipRows', ctx),
      () => currentDefaultDialect.skipRows,
    ),
    trim: Option.getOrElse(trim, () =>
      Option.getOrElse(
        Option.map(skipInitialSpace, (flag): Trim => (flag ? 'start' : 'false')),
        () => currentDefaultDialect.trim,
      ),
    ),
  };
};

const transformationOf = (obj: Obj, ctx: Ctx): Option.Option<Transformation> => {
  checkKeys(obj, 'Template', ctx);
  const required = (key: string) => {
    const option = linkProperty(obj, key, ctx);
    if (Option.isNone(option)) error(ctx, `transformation needs ${key}`);
    return option;
  };
  const url = required('url');
  const scriptFormat = required('scriptFormat');
  const targetFormat = required('targetFormat');
  const source = Option.flatMap(stringProperty(obj, 'source', ctx), (text) => {
    if (text === 'json' || text === 'rdf') return Option.some(text);
    warn(ctx, `transformation source must be "json" or "rdf", not ${quote(text)}`);
    return Option.none();
  });
  return Option.map(Option.all([url, scriptFormat, targetFormat]), ([text, sf, tf]) => ({
    ...optional('id', idOf(obj, ctx)),
    url: text,
    scriptFormat: sf,
    targetFormat: tf,
    ...optional('source', source),
    titles: Option.match(get(obj, 'titles'), {
      onNone: () => ({}),
      onSome: (value) => naturalLanguage(value, 'titles', ctx),
    }),
    common: commonProperties(obj, ctx),
  }));
};

const tableDirectionOf = (obj: Obj, ctx: Ctx): Option.Option<TableDirection> =>
  Option.flatMap(get(obj, 'tableDirection'), (value): Option.Option<TableDirection> => {
    if (value === 'ltr' || value === 'rtl' || value === 'auto') return Option.some(value);
    warn(ctx, `tableDirection must be "ltr", "rtl" or "auto", not ${quote(value)}`);
    return Option.some('auto');
  });

// -----------------------------------------------------------------------------
// Object properties referencing other documents
// -----------------------------------------------------------------------------

interface Located {
  readonly obj: Obj;
  readonly ctx: Ctx;
}

const contextOf = (
  doc: Obj,
  url: string,
  issues: Array<Report.Issue>,
  required: boolean,
): Result.Result<Ctx, MetadataError> => {
  const fail = (message: string) => Result.fail(new MetadataError({ message, url }));
  const ctx: Ctx = { url, base: url, language: Option.none(), issues };
  return Option.match(get(doc, '@context'), {
    onNone: () =>
      required ? fail('a metadata document must have a @context') : Result.succeed(ctx),
    onSome: (current) => {
      if (current === CSVW_CONTEXT) return Result.succeed(ctx);
      if (!Json.isArray(current) || Array.length(current) !== 2 || current[0] !== CSVW_CONTEXT)
        return fail(`@context must be "${CSVW_CONTEXT}" or ["${CSVW_CONTEXT}", {…}]`);
      const local = current[1];
      if (local === undefined || !Json.isObject(local))
        return fail('the local @context must be an object');
      const others = Array.filter(
        Json.keys(local),
        (key) => key !== '@base' && key !== '@language',
      );
      if (Array.isReadonlyArrayNonEmpty(others))
        return fail(
          `the local @context must only define @base and @language, not ${Array.join(others, ', ')}`,
        );
      const base = Option.match(get(local, '@base'), {
        onNone: () => url,
        onSome: (other) => {
          if (Predicate.isString(other)) return Url.resolve(other, url);
          issues.push(Report.warning('@base must be a string', { table: url }));
          return url;
        },
      });
      const language = Option.flatMap(get(local, '@language'), (item) => {
        if (Predicate.isString(item) && isLanguageTag(item)) return Option.some(item);
        issues.push(
          Report.warning(`@language ${quote(item)} is not a valid language tag`, { table: url }),
        );
        return Option.none();
      });
      return Result.succeed({ url, base, language, issues });
    },
  });
};

const parseDocument = (text: string, url: string): Result.Result<Schema.Json, MetadataError> =>
  Result.mapError(
    Json.parseJson(text),
    (message) => new MetadataError({ message: `invalid JSON: ${message}`, url }),
  );

const objectProperty = (
  obj: Obj,
  key: string,
  ctx: Ctx,
  load: Fetch,
): Effect.Effect<Option.Option<Located>, MetadataError> =>
  Option.match(get(obj, key), {
    onNone: () => Effect.succeedNone,
    onSome: (value) => {
      if (Json.isObject(value)) {
        if (Json.has(value, '@context')) error(ctx, `${key} must not have a @context`);
        return Effect.succeedSome({ obj: value, ctx });
      }
      if (Predicate.isString(value)) {
        const url = Url.resolve(value, ctx.base);
        return Effect.flatMap(load(url), (text) =>
          Effect.fromResult(
            Result.flatMap(parseDocument(text, url), (doc) => {
              if (!Json.isObject(doc))
                return Result.fail(new MetadataError({ message: `${key} must be an object`, url }));
              return Result.map(contextOf(doc, url, ctx.issues, false), (sub) =>
                Option.some({
                  obj: Json.has(doc, '@id') ? doc : Json.set(doc, '@id', url),
                  ctx: sub,
                }),
              );
            }),
          ),
        );
      }
      warn(ctx, `${key} must be an object or a URL, not ${quote(value)}`);
      return Effect.succeedSome({ obj: {}, ctx });
    },
  });

// -----------------------------------------------------------------------------
// Tables and table groups
// -----------------------------------------------------------------------------

/** The properties table and table group descriptions share. */
const sharedProperties = Effect.fnUntraced(function* (obj: Obj, ctx: Ctx, load: Fetch) {
  const schema = yield* objectProperty(obj, 'tableSchema', ctx, load);
  const dialect = yield* objectProperty(obj, 'dialect', ctx, load);

  return {
    ...optional('id', idOf(obj, ctx)),
    ...optional(
      'dialect',
      Option.map(dialect, (located) => dialectOf(located.obj, located.ctx)),
    ),
    notes: notesOf(obj, ctx),
    ...optional('tableDirection', tableDirectionOf(obj, ctx)),
    ...optional(
      'tableSchema',
      Option.map(schema, (located) => schemaOf(located.obj, located.ctx)),
    ),
    transformations: Array.getSomes(
      Array.map(arrayProperty(obj, 'transformations', ctx), (jsonObject) =>
        transformationOf(jsonObject, ctx),
      ),
    ),
    inherited: inheritedOf(obj, ctx),
    common: commonProperties(obj, ctx),
  };
});

const describedTable = Effect.fnUntraced(function* (obj: Obj, ctx: Ctx, load: Fetch) {
  checkKeys(obj, 'Table', ctx);
  const url = linkProperty(obj, 'url', ctx);
  if (Option.isNone(url) || !Predicate.isString(obj['url'])) error(ctx, 'a table must have a url');
  const shared = yield* sharedProperties(obj, ctx, load);

  const table: Table = {
    ...shared,
    url: Option.getOrElse(url, () => ctx.base),
    isSuppressed: Option.getOrElse(booleanProperty(obj, 'suppressOutput', ctx), () => false),
  };
  return table;
});

const describedGroup = Effect.fnUntraced(function* (obj: Obj, ctx: Ctx, load: Fetch) {
  checkKeys(obj, 'TableGroup', ctx);
  const tables = yield* Effect.forEach(
    arrayProperty(obj, 'tables', ctx),
    (jsonObject) => describedTable(jsonObject, ctx, load),
    { concurrency: 1 },
  );
  if (!Array.isReadonlyArrayNonEmpty(tables))
    error(ctx, 'a table group must have at least one table');
  const shared = yield* sharedProperties(obj, ctx, load);

  const group: TableGroup = { ...shared, tables };
  return group;
});

/**
 * Decodes a parsed metadata document found at `url` into a normalized table
 * group (a table description becomes a group of one), fetching the schemas
 * and dialects it references by URL with `load`. Warnings are returned with
 * the group; errors fail with `MetadataError`.
 *
 * @since 0.1.0
 * @category decoding
 */
export const decodeJson = Effect.fnUntraced(function* (
  document: Schema.Json,
  url: string,
  load: Fetch,
): Effect.fn.Return<Decoded, MetadataError> {
  if (!Json.isObject(document))
    return yield* new MetadataError({ message: 'a metadata document must be an object', url });
  const issues: Array<Report.Issue> = [];
  const ctx = yield* Effect.fromResult(contextOf(document, url, issues, true));
  const isGroup = Json.has(document, 'tables');
  if (!isGroup && !Json.has(document, 'url')) {
    return yield* new MetadataError({
      message: 'a metadata document must describe a table group (tables) or a table (url)',
      url,
    });
  }
  const group: TableGroup = isGroup
    ? yield* describedGroup(document, ctx, load)
    : {
        tables: [yield* describedTable(document, ctx, load)],
        notes: [],
        transformations: [],
        inherited: {},
        common: {},
      };
  const first = Array.findFirst(issues, (issue) => issue.level === 'error');
  if (Option.isSome(first)) return yield* new MetadataError({ message: first.value.message, url });

  return { group, warnings: issues };
});

/**
 * Decodes metadata text found at `url` (see `decodeJson`); invalid JSON fails
 * with `MetadataError`.
 *
 * @since 0.1.0
 * @category decoding
 */
export const decode = (
  text: string,
  url: string,
  load: Fetch,
): Effect.Effect<Decoded, MetadataError> =>
  Effect.flatMap(Effect.fromResult(parseDocument(text, url)), (doc) => decodeJson(doc, url, load));

/**
 * A `Fetch` that fails for every URL: for metadata that references no other
 * document.
 *
 * @since 0.1.0
 * @category decoding
 */
export const noFetch: Fetch = (url) =>
  Effect.fail(new MetadataError({ message: `cannot fetch ${url}`, url }));

// -----------------------------------------------------------------------------
// Inheritance, names and compatibility
// -----------------------------------------------------------------------------

/**
 * The effective inherited properties of a column: its own, then its schema's,
 * its table's and its group's.
 *
 * @since 0.1.0
 * @category inheritance
 */
export const inherit = (...levels: ReadonlyArray<Inherited>): Inherited =>
  Array.reduceRight(levels, noInherited, (acc, level) => ({ ...acc, ...level }));

const noInherited: Inherited = {};

/**
 * The table's effective schema: its own, or its group's.
 *
 * @since 0.1.0
 * @category inheritance
 */
export const schemaOfTable = (group: TableGroup, table: Table): Option.Option<TableSchema> =>
  Option.orElse(Option.fromNullishOr(table.tableSchema), () =>
    Option.fromNullishOr(group.tableSchema),
  );

/**
 * The table's effective dialect: its own, its group's, or the default.
 *
 * @since 0.1.0
 * @category inheritance
 */
export const dialectOfTable = (group: TableGroup, table: Table): Dialect =>
  table.dialect ?? group.dialect ?? defaultDialect;

/**
 * Whether two language tags match for title comparison: `und` matches any
 * language, and tags match when equal after truncation to the shorter one.
 *
 * @since 0.1.0
 * @category compatibility
 */
export const languagesMatch = (left: string, right: string): boolean => {
  if (left === 'und' || right === 'und') return true;
  const firstSplitResult = left.toLowerCase().split('-');
  const secondSplitResult = right.toLowerCase().split('-');
  const smallest = Math.min(Array.length(firstSplitResult), Array.length(secondSplitResult));
  return (
    Array.join(Array.take(firstSplitResult, smallest), '-') ===
    Array.join(Array.take(secondSplitResult, smallest), '-')
  );
};

const titleEntries = (titles: LanguageMap): ReadonlyArray<readonly [string, string]> =>
  Array.flatMap(Record.toEntries(titles), ([lang, ts]) =>
    Array.map(ts, (text) => [lang, text] as const),
  );

/**
 * Whether two column descriptions are compatible (§Schema Compatibility).
 *
 * @since 0.1.0
 * @category compatibility
 */
export const columnsCompatible = (first: Column, second: Column, validating: boolean): boolean => {
  const aTitles = titleEntries(first.titles);
  const bTitles = titleEntries(second.titles);
  const aEmpty = first.name === undefined && !Array.isReadonlyArrayNonEmpty(aTitles);
  const bEmpty = second.name === undefined && !Array.isReadonlyArrayNonEmpty(bTitles);
  if (aEmpty || bEmpty) return true;
  if (first.name !== undefined && first.name === second.name) return true;
  if (
    Array.some(aTitles, ([la, ta]) =>
      Array.some(bTitles, ([lb, tb]) => ta === tb && languagesMatch(la, lb)),
    )
  )
    return true;
  if (!validating) {
    const nameOnly = (current: Column, ts: ReadonlyArray<unknown>) =>
      current.name !== undefined && !Array.isReadonlyArrayNonEmpty(ts);
    const titlesOnly = (current: Column, ts: ReadonlyArray<unknown>) =>
      current.name === undefined && Array.isReadonlyArrayNonEmpty(ts);
    if (
      (nameOnly(first, aTitles) && titlesOnly(second, bTitles)) ||
      (titlesOnly(first, aTitles) && nameOnly(second, bTitles))
    )
      return true;
  }
  return false;
};

/**
 * Checks a table's schema against the columns embedded in its data
 * (§Schema Compatibility), returning the reason they are incompatible.
 *
 * @since 0.1.0
 * @category compatibility
 */
export const checkCompatible = (
  schema: ReadonlyArray<Column>,
  embedded: ReadonlyArray<Column>,
  validating: boolean,
): Option.Option<string> => {
  const real = Array.filter(schema, (current) => !current.isVirtual);
  if (Array.length(real) !== Array.length(embedded))
    return Option.some(
      `the metadata describes ${Array.length(real)} columns but the data has ${Array.length(embedded)}`,
    );
  return Option.map(
    Array.findFirstIndex(
      Array.zip(real, embedded),
      ([first, second]) => !columnsCompatible(first, second, validating),
    ),
    (index) => `column ${index + 1} of the metadata is not compatible with the data's header`,
  );
};

/**
 * Whether a table group describes the table at `url` (URLs compared after
 * normalization).
 *
 * @since 0.1.0
 * @category compatibility
 */
export const describes = (group: TableGroup, url: string): boolean =>
  Array.some(group.tables, (table) => Url.normalize(table.url) === Url.normalize(url));

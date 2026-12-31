/**
 * RDF/JSON (https://www.w3.org/TR/rdf-json/), media type
 * `application/rdf+json`.
 *
 * The document structure is described with Effect `Schema`s, so decoding
 * validates the JSON shape and reports precise errors. `RdfJsonFromString`
 * decodes JSON text into a typed `Document`, and `DatasetFromRdfJson` /
 * `DatasetFromString` transform documents into core `Dataset`s and back.
 *
 * ## RDF 1.2 extensions
 *
 * RDF/JSON predates RDF 1.2. This module defines two backwards-compatible
 * extensions, accepted when parsing by default and written only when
 * `extensions: true` is passed to the serializer:
 *
 * - **Base direction**: a literal object with a `"lang"` may carry
 *   `"direction": "ltr" | "rtl"`, denoting a directional language-tagged
 *   string (`rdf:dirLangString`).
 * - **Triple terms**: an object value `{ "type": "triple", "value": { … } }`
 *   whose `value` has `"subject"` (a `uri` or `bnode` value), `"predicate"`
 *   (a `uri` value) and `"object"` (any object value, including another
 *   triple term) members.
 *
 * ```json
 * {
 *   "http://example.org/s": {
 *     "http://example.org/says": [
 *       { "type": "literal", "value": "שלום", "lang": "he", "direction": "rtl" },
 *       { "type": "triple", "value": {
 *           "subject": { "type": "uri", "value": "http://example.org/a" },
 *           "predicate": { "type": "uri", "value": "http://example.org/b" },
 *           "object": { "type": "literal", "value": "c" } } }
 *     ]
 *   }
 * }
 * ```
 *
 * RDF/JSON describes a single graph: serialising quads in named graphs fails
 * unless `mergeGraphs: true` is given.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import { constVoid } from 'effect/Function';
import * as Iterable from 'effect/Iterable';
import * as Match from 'effect/Match';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaIssue from 'effect/SchemaIssue';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import * as Dataset from '../Dataset.ts';
import * as PrefixMap from '../PrefixMap.ts';
import * as Serialization from '../Serialization.ts';
import * as Term from '../Term.ts';
import { parse as parseJson } from '../internal/json.ts';

const FORMAT_NAME = 'RDF/JSON';
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const RDF_DIR_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString';

/**
 * The RDF/JSON format description.
 *
 * @since 0.1.0
 * @category formats
 */
export const format: Serialization.Format = Serialization.makeFormat({
  name: FORMAT_NAME,
  mediaType: 'application/rdf+json',
  extensions: ['rj'],
  datasets: false,
});

// Spans are named `RdfJson.parse`, `RdfJson.serialize`.
const trace: Serialization.SpanTarget = { module: 'RdfJson', format };

// -----------------------------------------------------------------------------
// Document model
// -----------------------------------------------------------------------------

/**
 * An IRI value: `{ "type": "uri", "value": "http://…" }`.
 *
 * @since 0.1.0
 * @category models
 */
export type UriValue = {
  readonly type: 'uri';
  readonly value: string;
};

/**
 * A blank node value: `{ "type": "bnode", "value": "_:label" }`.
 *
 * @since 0.1.0
 * @category models
 */
export type BlankNodeValue = {
  readonly type: 'bnode';
  readonly value: string;
};

/**
 * A literal value. `lang` and `datatype` are mutually exclusive;
 * `direction` is an RDF 1.2 extension that requires `lang`.
 *
 * @since 0.1.0
 * @category models
 */
export type LiteralValue = {
  readonly type: 'literal';
  readonly value: string;
  readonly lang?: string;
  readonly datatype?: string;
  readonly direction?: Term.Direction;
};

/**
 * An RDF 1.2 triple term value (extension).
 *
 * @since 0.1.0
 * @category models
 */
export type TripleTermValue = {
  readonly type: 'triple';
  readonly value: {
    readonly subject: UriValue | BlankNodeValue;
    readonly predicate: UriValue;
    readonly object: ObjectValue;
  };
};

/**
 * Any value in the object position.
 *
 * @since 0.1.0
 * @category models
 */
export type ObjectValue = UriValue | BlankNodeValue | LiteralValue | TripleTermValue;

/**
 * An RDF/JSON document: subject → predicate → array of object values.
 * Subjects are IRIs or blank node labels (`"_:label"`).
 *
 * @since 0.1.0
 * @category models
 */
export interface Document {
  readonly [subject: string]: { readonly [predicate: string]: ReadonlyArray<ObjectValue> };
}

// -----------------------------------------------------------------------------
// Schemas
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category schemas
 */
export const UriValue: Schema.Codec<UriValue> = Schema.Struct({
  type: Schema.Literal('uri'),
  value: Schema.String,
}).annotate({ identifier: 'UriValue', description: 'An RDF/JSON IRI value' });

/**
 * @since 0.1.0
 * @category schemas
 */
export const BlankNodeValue: Schema.Codec<BlankNodeValue> = Schema.Struct({
  type: Schema.Literal('bnode'),
  value: Schema.String.check(
    Schema.isPattern(/^_:.+$/s, { message: 'Blank node values must have the form "_:label"' }),
  ),
}).annotate({ identifier: 'BlankNodeValue', description: 'An RDF/JSON blank node value' });

const Direction = Schema.Literals(['ltr', 'rtl']);

/**
 * @since 0.1.0
 * @category schemas
 */
export const LiteralValue: Schema.Codec<LiteralValue> = Schema.Struct({
  type: Schema.Literal('literal'),
  value: Schema.String,
  lang: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(/^[a-zA-Z]+(-[a-zA-Z0-9]+)*$/, { message: 'Invalid language tag' }),
    ),
  ),
  datatype: Schema.optionalKey(Schema.String),
  direction: Schema.optionalKey(Direction),
})
  .check(
    Schema.makeFilter(
      (literal) =>
        literal.lang !== undefined &&
        literal.datatype !== undefined &&
        literal.datatype !== RDF_LANG_STRING &&
        literal.datatype !== RDF_DIR_LANG_STRING
          ? { path: ['datatype'], issue: '"datatype" cannot be combined with "lang"' }
          : undefined,
      {
        identifier: 'LiteralLangDatatype',
        title: 'Language or datatype',
        description: 'A literal with a "lang" has no "datatype" other than rdf:langString',
      },
    ),
    Schema.makeFilter(
      (literal) =>
        literal.direction !== undefined && literal.lang === undefined
          ? { path: ['direction'], issue: '"direction" requires "lang"' }
          : undefined,
      {
        identifier: 'LiteralDirectionLang',
        title: 'Direction requires language',
        description: 'A literal with a "direction" also has a "lang"',
      },
    ),
  )
  .annotate({ identifier: 'LiteralValue', description: 'An RDF/JSON literal value' });

const SubjectValue = Schema.Union([UriValue, BlankNodeValue]);

/**
 * An RDF 1.2 triple term (extension).
 *
 * @since 0.1.0
 * @category schemas
 */
export const TripleTermValue: Schema.Codec<TripleTermValue> = Schema.Struct({
  type: Schema.Literal('triple'),
  value: Schema.Struct({
    subject: SubjectValue,
    predicate: UriValue,
    object: Schema.suspend((): Schema.Codec<ObjectValue> => ObjectValue),
  }),
}).annotate({ identifier: 'TripleTermValue', description: 'An RDF 1.2 triple term (extension)' });

/**
 * Any object value, including the RDF 1.2 extensions.
 *
 * @since 0.1.0
 * @category schemas
 */
export const ObjectValue: Schema.Codec<ObjectValue> = Schema.Union([
  UriValue,
  BlankNodeValue,
  LiteralValue,
  TripleTermValue,
]).annotate({
  expected: 'an RDF/JSON value ("type" must be "uri", "bnode", "literal" or "triple")',
});

/**
 * The type of an object value in strict RDF/JSON (the `StrictObjectValue`
 * schema's decoded type).
 *
 * @since 0.1.0
 * @category models
 */
export type StrictObjectValue = typeof StrictObjectValue.Type;

/**
 * An object value in strict RDF/JSON: no triple terms and no base
 * direction.
 *
 * @since 0.1.0
 * @category schemas
 */
export const StrictObjectValue: Schema.Codec<UriValue | BlankNodeValue | LiteralValue> =
  Schema.Union([
    UriValue,
    BlankNodeValue,
    LiteralValue.check(
      Schema.makeFilter(
        (literalValue) =>
          literalValue.direction !== undefined
            ? {
                path: ['direction'],
                issue: '"direction" is an RDF 1.2 extension (disabled in strict mode)',
              }
            : undefined,
        {
          identifier: 'StrictLiteralDirection',
          title: 'No base direction',
          description: 'A strict RDF/JSON literal has no "direction"',
        },
      ),
    ),
  ]).annotate({
    expected: 'an RDF/JSON value ("type" must be "uri", "bnode" or "literal")',
  });

const makeDocument = (value: Schema.Codec<ObjectValue>): Schema.Codec<Document> =>
  Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Array(value)));

/**
 * An RDF/JSON document, accepting the RDF 1.2 extensions.
 *
 * @since 0.1.0
 * @category schemas
 */
export const Document: Schema.Codec<Document> = makeDocument(ObjectValue).annotate({
  description: 'An RDF/JSON document (with the RDF 1.2 extensions)',
});

/**
 * A strict RDF/JSON document, rejecting the RDF 1.2 extensions.
 *
 * @since 0.1.0
 * @category schemas
 */
export const StrictDocument: Schema.Codec<Document> = makeDocument(StrictObjectValue).annotate({
  description: 'A strict RDF/JSON document',
});

/**
 * The decoded type of `RdfJsonFromString`: a validated `Document`.
 *
 * @since 0.1.0
 * @category models
 */
export type RdfJsonFromString = typeof RdfJsonFromString.Type;

/**
 * Decodes RDF/JSON text into a validated `Document` (and encodes documents
 * as JSON text).
 *
 * @since 0.1.0
 * @category schemas
 */
export const RdfJsonFromString: Schema.Codec<Document, string> = Schema.fromJsonString(Document);

// -----------------------------------------------------------------------------
// Conversions
// -----------------------------------------------------------------------------

/**
 * Options for converting RDF/JSON documents to datasets.
 *
 * @since 0.1.0
 * @category models
 */
export interface ToDatasetOptions {
  /** The graph to place triples in. Defaults to the default graph. */
  readonly graph?: Term.Graph;
  /**
   * Prefix for blank node labels. Defaults to a fresh prefix per document,
   * so that blank nodes from different documents never clash.
   */
  readonly blankNodePrefix?: string;
}

/**
 * Converts a (validated) RDF/JSON document to a dataset.
 *
 * @since 0.1.0
 * @category conversions
 */
export const toDataset = (document: Document, options?: ToDatasetOptions): Dataset.Dataset => {
  const prefix = options?.blankNodePrefix ?? Serialization.freshBlankNodePrefix();
  const graph = options?.graph ?? Term.defaultGraph;
  const blank = (label: string) => new Term.BlankNode(prefix + label.slice(2));
  const subjectTerm = (key: string): Term.NamedNode | Term.BlankNode =>
    key.startsWith('_:') ? blank(key) : new Term.NamedNode(key);
  // Built once per document: `objectTerm` runs for every object value.
  const objectTerm: (v: ObjectValue) => Term.Object = Match.type<ObjectValue>().pipe(
    Match.withReturnType<Term.Object>(),
    Match.when({ type: 'uri' }, (uri) => new Term.NamedNode(uri.value)),
    Match.when({ type: 'bnode' }, (bnode) => blank(bnode.value)),
    Match.when({ type: 'literal' }, (literal) => {
      if (literal.lang !== undefined) {
        return Term.literal(
          literal.value,
          literal.direction !== undefined
            ? { language: literal.lang, direction: literal.direction }
            : literal.lang,
        );
      }
      return Term.literal(literal.value, new Term.NamedNode(literal.datatype ?? XSD_STRING));
    }),
    Match.when(
      { type: 'triple' },
      (triple) =>
        new Term.Triple(
          triple.value.subject.type === 'uri'
            ? new Term.NamedNode(triple.value.subject.value)
            : blank(triple.value.subject.value),
          new Term.NamedNode(triple.value.predicate.value),
          objectTerm(triple.value.object),
        ),
    ),
    Match.exhaustive,
  );
  return Dataset.mutate(Dataset.empty, (builder) =>
    Array.forEach(Record.toEntries(document), ([text, predicates]) => {
      const subject = subjectTerm(text);
      Array.forEach(Record.toEntries(predicates), ([path, objects]) => {
        const predicate = new Term.NamedNode(path);
        Array.forEach(objects, (objectValue) =>
          builder.add(new Term.Quad(subject, predicate, objectTerm(objectValue), graph)),
        );
      });
    }),
  );
};

/**
 * Options for converting quads to RDF/JSON.
 *
 * @since 0.1.0
 * @category models
 */
export interface FromQuadsOptions {
  /**
   * Whether to use the RDF 1.2 extensions (base direction and triple terms).
   * When `false` (the default), data that needs them is rejected with an
   * `RdfSerializeError`.
   */
  readonly extensions?: boolean;
  /**
   * Whether to merge quads from named graphs into the single RDF/JSON graph.
   * When `false` (the default), quads in named graphs are rejected.
   */
  readonly mergeGraphs?: boolean;
}

class SerializeFailure {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

// Subject, predicate, object only — not `Term.QuadOrder`, which sorts by graph first: RDF/JSON
// has no graphs, so quads from every graph interleave by their triple.
const quadOrder: Order.Order<Term.Quad> = Order.combineAll([
  Order.mapInput(Term.Order, (quad: Term.Quad) => quad.subject),
  Order.mapInput(Term.Order, (quad: Term.Quad) => quad.predicate),
  Order.mapInput(Term.Order, (quad: Term.Quad) => quad.object),
]);

const failSerialize = (message: string): never => {
  throw new SerializeFailure(message);
};

const resourceValue = (node: Term.NamedNode | Term.BlankNode): UriValue | BlankNodeValue =>
  Term.isNamedNode(node)
    ? { type: 'uri', value: node.value }
    : { type: 'bnode', value: `_:${node.value}` };

const fromQuadsUnsafe = (quads: Iterable<Term.Quad>, options: FromQuadsOptions): Document => {
  const extensions = options.extensions ?? false;
  // Built once per serialisation: `objectValue` runs for every object term.
  const objectValue: (t: Term.Object) => ObjectValue = Match.type<Term.Object>().pipe(
    Match.withReturnType<ObjectValue>(),
    Match.tag('NamedNode', 'BlankNode', (node) => resourceValue(node)),
    Match.tag('Literal', (literal) => {
      if (literal.language !== '') {
        if (Option.isNone(literal.direction))
          return { type: 'literal', value: literal.value, lang: literal.language };
        if (!extensions) {
          failSerialize(
            `The literal ${literal.key} has a base direction, which requires the RDF/JSON extensions`,
          );
        }
        return {
          type: 'literal',
          value: literal.value,
          lang: literal.language,
          direction: literal.direction.value,
        };
      }
      return literal.datatype.value === XSD_STRING
        ? { type: 'literal', value: literal.value }
        : { type: 'literal', value: literal.value, datatype: literal.datatype.value };
    }),
    Match.tag('Triple', (triple) => {
      if (!extensions) {
        failSerialize(`The triple term ${triple.key} requires the RDF/JSON extensions`);
      }
      const subject = triple.subject;
      if (Term.isTriple(subject)) {
        throw new SerializeFailure(
          `Triple terms cannot have triple terms as subjects: ${triple.key}`,
        );
      }
      return {
        type: 'triple',
        value: {
          subject: resourceValue(subject),
          predicate: { type: 'uri', value: triple.predicate.value },
          object: objectValue(triple.object),
        },
      };
    }),
    Match.exhaustive,
  );
  const merge = options.mergeGraphs ?? false;
  const seen = MutableHashSet.empty<string>();
  const sorted = Array.sort(quads, quadOrder);
  const document: { [subject: string]: { [predicate: string]: Array<ObjectValue> } } = {};
  Array.forEach(sorted, (quad) => {
    if (!Term.isDefaultGraph(quad.graph) && !merge) {
      failSerialize(`RDF/JSON cannot represent named graphs (found graph ${quad.graph.key})`);
    }
    const tripleKey = `${quad.subject.key} ${quad.predicate.key} ${quad.object.key}`;
    if (MutableHashSet.has(seen, tripleKey)) return;
    MutableHashSet.add(seen, tripleKey);
    const subject = quad.subject;
    if (Term.isTriple(subject)) {
      throw new SerializeFailure('RDF/JSON cannot represent triple terms as subjects');
    }
    const value = Term.isNamedNode(subject) ? subject.value : `_:${subject.value}`;
    const predicates = (document[value] ??= {});
    (predicates[quad.predicate.value] ??= []).push(objectValue(quad.object));
  });
  return document;
};

/**
 * Converts quads to an RDF/JSON document.
 *
 * @since 0.1.0
 * @category conversions
 */
export const fromQuads = (
  quads: Iterable<Term.Quad>,
  options?: FromQuadsOptions,
): Effect.Effect<Document, Serialization.RdfSerializeError> =>
  Effect.try({
    try: () => fromQuadsUnsafe(quads, options ?? {}),
    // Anything but a `SerializeFailure` is a bug: rethrown, it becomes a defect.
    catch: (entry) => {
      if (entry instanceof SerializeFailure) {
        return new Serialization.RdfSerializeError({ format: FORMAT_NAME, message: entry.message });
      }
      throw entry;
    },
  });

/**
 * Builds a schema transforming RDF/JSON documents into datasets and back,
 * with the given conversion options.
 *
 * @since 0.1.0
 * @category schemas
 */
export const makeDatasetSchema = (
  options?: ToDatasetOptions & FromQuadsOptions & { readonly strict?: boolean },
): Schema.Codec<Dataset.Dataset, Document> =>
  (options?.strict === true ? StrictDocument : Document).pipe(
    Schema.decodeTo(
      Dataset.DatasetSchema,
      SchemaTransformation.transformEffect({
        decode: (document: Document) =>
          Effect.map(Serialization.blankNodePrefix(options), (blankNodePrefix) =>
            toDataset(document, { ...options, blankNodePrefix }),
          ),
        encode: (dataset: Dataset.Dataset) =>
          fromQuads(dataset, options).pipe(
            Effect.mapError(
              (error) => new SchemaIssue.InvalidValue({ message: error.message }, dataset),
            ),
          ),
      }),
    ),
  );

/**
 * A schema transforming RDF/JSON documents into datasets and back. Decoding
 * accepts the RDF 1.2 extensions; encoding writes strict RDF/JSON and fails
 * for data that needs the extensions or uses named graphs.
 *
 * @since 0.1.0
 * @category schemas
 */
export const DatasetFromRdfJson: Schema.Codec<Dataset.Dataset, Document> = makeDatasetSchema();

/**
 * The decoded type of `DatasetFromString`: a `Dataset`.
 *
 * @since 0.1.0
 * @category models
 */
export type DatasetFromString = typeof DatasetFromString.Type;

/**
 * A schema transforming RDF/JSON text into datasets and back.
 *
 * @since 0.1.0
 * @category schemas
 */
export const DatasetFromString: Schema.Codec<Dataset.Dataset, string> = Schema.fromJsonString(
  DatasetFromRdfJson,
  { space: 2 },
);

// -----------------------------------------------------------------------------
// Parser / serializer
// -----------------------------------------------------------------------------

/**
 * Options for parsing RDF/JSON.
 *
 * @since 0.1.0
 * @category models
 */
export interface ParseOptions extends Serialization.ParseOptions {
  /** Reject the RDF 1.2 extensions. Defaults to `false`. */
  readonly strict?: boolean;
}

/**
 * Finds the offset of the first JSON syntax error (JavaScript engines do not
 * always report one). Only used once `JSON.parse` has failed.
 */
const jsonErrorOffset = (input: string): number => {
  let index = 0;
  const ws = () => {
    WHITESPACE.lastIndex = index;
    index += WHITESPACE.exec(input)?.[0].length ?? 0;
  };
  const fail = (): never => {
    throw index;
  };
  const string = () => {
    // The longest well-formed prefix of the string; it fails where it stops
    // unless a closing quote follows.
    STRING_PREFIX.lastIndex = index;
    index += STRING_PREFIX.exec(input)?.[0].length ?? 0;
    if (input[index] !== '"') fail();
    index++;
  };
  const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
  /** The members of an object or the items of an array, up to the closing `end`. */
  const elements = (end: string, element: () => void) => {
    index++;
    ws();
    if (input[index] === end) {
      index++;
      return;
    }
    repeat(() => {
      element();
      ws();
      if (input[index] === ',') {
        index++;
        return true;
      }
      if (input[index] !== end) fail();
      index++;
      return false;
    });
  };
  const member = () => {
    ws();
    if (input[index] !== '"') fail();
    string();
    ws();
    if (input[index] !== ':') fail();
    index++;
    value();
  };
  const value = (): void => {
    ws();
    const inputEntry = input[index];
    if (inputEntry === '{') elements('}', member);
    else if (inputEntry === '[') elements(']', value);
    else if (inputEntry === '"') string();
    else if (input.startsWith('true', index)) index += 4;
    else if (input.startsWith('false', index)) index += 5;
    else if (input.startsWith('null', index)) index += 4;
    else {
      NUMBER.lastIndex = index;
      const match = NUMBER.exec(input);
      if (match === null) fail();
      else index += match[0].length;
    }
  };
  const scan = () => {
    value();
    ws();
    return index;
  };
  // `fail` throws at the offending offset, which is `i`.
  return Result.getOrElse(Result.try(scan), () => index);
};

const WHITESPACE = /[ \t\n\r]*/y;

/**
 * The longest well-formed prefix of a JSON string, from its opening quote:
 * any character but `"`, `\` and U+0000–U+001F (the C0 controls; DEL and the
 * C1 controls are allowed), or an escape.
 */
const STRING_PREFIX = /"(?:[^"\\\p{Cc}]|[\x7f-\x9f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/uy;

/** Runs `step` until it returns `false`. */
const repeat = (step: () => boolean): void =>
  Iterable.forEach(
    Iterable.unfold(true, (again) =>
      again ? Option.some([undefined, step()] as const) : Option.none(),
    ),
    constVoid,
  );

const jsonErrorPosition = (input: string) => {
  const offset = jsonErrorOffset(input);
  const before = input.slice(0, offset);
  const line = before.split('\n').length;
  return { line, column: offset - before.lastIndexOf('\n') };
};

/**
 * Parses RDF/JSON text into a dataset. The document shape is validated with
 * the `Document` schema (or `StrictDocument` when `strict` is set), and
 * validation failures are reported as `RdfParseError`s.
 *
 * @since 0.1.0
 * @category parsing
 */
export const parse = (
  input: string,
  options?: ParseOptions,
): Effect.Effect<Serialization.ParseResult, Serialization.RdfParseError> =>
  Effect.gen(function* () {
    const json = yield* Effect.fromResult(parseJson(input)).pipe(
      Effect.mapError(
        (error) =>
          new Serialization.RdfParseError({
            format: FORMAT_NAME,
            message: `Invalid JSON: ${error.message}`,
            ...jsonErrorPosition(input),
          }),
      ),
    );
    const document = yield* Schema.decodeUnknownEffect(
      options?.strict === true ? StrictDocument : Document,
    )(json).pipe(
      Effect.mapError(
        (error) => new Serialization.RdfParseError({ format: FORMAT_NAME, message: error.message }),
      ),
    );
    const blankNodePrefix = yield* Serialization.blankNodePrefix(options);

    return {
      dataset: toDataset(document, { ...options, blankNodePrefix }),
      prefixes: PrefixMap.empty,
      baseIri: Option.fromUndefinedOr(options?.baseIri),
    };
  }).pipe(Serialization.withParseSpan(trace, input));

/**
 * Options for serialising RDF/JSON.
 *
 * @since 0.1.0
 * @category models
 */
export interface SerializeOptions extends Serialization.SerializeOptions, FromQuadsOptions {
  /** Indentation passed to `JSON.stringify`. Defaults to 2 spaces. */
  readonly space?: number | string;
}

/**
 * Serialises quads as RDF/JSON text.
 *
 * @since 0.1.0
 * @category serializing
 */
export const serialize = (
  quads: Iterable<Term.Quad>,
  options?: SerializeOptions,
): Effect.Effect<string, Serialization.RdfSerializeError> =>
  fromQuads(quads, options).pipe(
    Effect.flatMap((document) =>
      Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: options?.space ?? 2 }))(
        document,
      ).pipe(
        Effect.mapError(
          (error) =>
            new Serialization.RdfSerializeError({ format: FORMAT_NAME, message: error.message }),
        ),
      ),
    ),
    Effect.map((text) => `${text}\n`),
    Serialization.withSerializeSpan(trace),
  );

/**
 * The RDF/JSON parser.
 *
 * @since 0.1.0
 * @category parsing
 */
export const parser: Serialization.Parser<ParseOptions> = Serialization.makeParser({
  format,
  parse,
});

/**
 * The RDF/JSON serializer.
 *
 * @since 0.1.0
 * @category serializing
 */
export const serializer: Serialization.Serializer<SerializeOptions> = Serialization.makeSerializer({
  format,
  serialize,
});

/**
 * The RDF/JSON codec. Its `schema` is `DatasetFromString`, so decoding
 * errors carry the precise schema issue.
 *
 * @since 0.1.0
 * @category codecs
 */
export const codec: Serialization.Codec<ParseOptions, SerializeOptions> = {
  ...Serialization.makeCodec(parser, serializer),
  schema: DatasetFromString,
};

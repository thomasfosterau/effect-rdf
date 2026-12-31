/**
 * Serialisation interfaces shared by every RDF syntax package.
 *
 * A syntax package (Turtle, JSON-LD, RDF/XML, …) provides a `Parser` and a
 * `Serializer`, usually combined into a `Codec`. Codecs expose an Effect
 * `Schema` transforming `string ⇄ Dataset`, and can be registered in the
 * `Formats` service for media-type based lookup and content negotiation.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Path from 'effect/Path';
import type * as PlatformError from 'effect/PlatformError';
import * as Schema from 'effect/Schema';
import { statementCount } from './internal/pending.ts';
import * as SchemaIssue from 'effect/SchemaIssue';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import * as Stream from 'effect/Stream';
import * as Dataset from './Dataset.ts';
import * as PrefixMap from './PrefixMap.ts';
import * as TextDecoder from './internal/textDecoder.ts';
import type * as Term from './Term.ts';

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * A syntax or semantic error encountered while parsing an RDF document.
 *
 * @since 0.1.0
 * @category errors
 */
export class RdfParseError extends Schema.TaggedError<
  RdfParseError,
  { readonly brand: unique symbol }
>()('RdfParseError', {
  format: Schema.String,
  message: Schema.String,
  line: Schema.optional(Schema.Int),
  column: Schema.optional(Schema.Int),
}) {}

/**
 * An error encountered while serialising quads, e.g. a quad that cannot be
 * represented in the target syntax (a named graph in Turtle).
 *
 * @since 0.1.0
 * @category errors
 */
export class RdfSerializeError extends Schema.TaggedError<
  RdfSerializeError,
  { readonly brand: unique symbol }
>()('RdfSerializeError', {
  format: Schema.String,
  message: Schema.String,
}) {}

// -----------------------------------------------------------------------------
// Formats
// -----------------------------------------------------------------------------

/**
 * Metadata describing an RDF concrete syntax.
 *
 * @since 0.1.0
 * @category models
 */
export interface Format {
  /** Human-readable name, e.g. `"Turtle"`. */
  readonly name: string;
  /** The preferred media type. */
  readonly mediaType: string;
  /** All media types (including the preferred one) that identify the syntax. */
  readonly mediaTypes: ReadonlyArray<string>;
  /** File extensions without the leading dot. */
  readonly extensions: ReadonlyArray<string>;
  /** Whether the syntax can represent named graphs. */
  readonly datasets: boolean;
}

/**
 * @since 0.1.0
 * @category constructors
 */
export const makeFormat = (
  format: Omit<Format, 'mediaTypes'> & { readonly mediaTypes?: ReadonlyArray<string> },
): Format => ({
  ...format,
  mediaTypes: format.mediaTypes ?? [format.mediaType],
});

// -----------------------------------------------------------------------------
// Parsing
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category models
 */
export interface ParseOptions {
  /** The base IRI against which relative IRIs are resolved. */
  readonly baseIri?: string;
  /**
   * The graph in which triples are placed when parsing a triples-only syntax.
   * Defaults to the default graph.
   */
  readonly graph?: Term.Graph;
  /**
   * Prefix for generated blank node labels. Defaults to a fresh prefix per
   * document so that blank nodes from different documents never clash.
   */
  readonly blankNodePrefix?: string;
}

/**
 * The result of parsing a complete document.
 *
 * @since 0.1.0
 * @category models
 */
export interface ParseResult {
  readonly dataset: Dataset.Dataset;
  /** Prefixes declared by the document, if the syntax supports them. */
  readonly prefixes: PrefixMap.PrefixMap;
  /** The final base IRI of the document, if any. */
  readonly baseIri: Option.Option<string>;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface Parser<Options extends ParseOptions = ParseOptions> {
  readonly format: Format;
  // Method syntax, so a parser for a narrower `Options` is still a `Parser` (bivariant
  // parameters) and registries need no `Parser`.
  /** Parses a complete document. */
  parse(this: void, input: string, options?: Options): Effect.Effect<ParseResult, RdfParseError>;
  /** Parses a stream of text chunks into a stream of quads. */
  parseStream<E, R>(
    this: void,
    input: Stream.Stream<string, E, R>,
    options?: Options,
  ): Stream.Stream<Term.Quad, RdfParseError | E, R>;
}

/**
 * Builds a `Parser`. When `parseStream` is not provided the stream is
 * buffered and parsed as a whole.
 *
 * @since 0.1.0
 * @category constructors
 */
export const makeParser = <Options extends ParseOptions = ParseOptions>(options: {
  readonly format: Format;
  readonly parse: (input: string, options?: Options) => Effect.Effect<ParseResult, RdfParseError>;
  readonly parseStream?: Parser<Options>['parseStream'];
}): Parser<Options> => ({
  format: options.format,
  parse: options.parse,
  parseStream:
    options.parseStream ??
    (<E, R>(input: Stream.Stream<string, E, R>, parseOptions?: Options) =>
      Stream.mkString(input).pipe(
        Effect.flatMap((text) => options.parse(text, parseOptions)),
        Effect.map((result) => result.dataset),
        Stream.fromIterableEffect,
      )),
});

// -----------------------------------------------------------------------------
// Serialising
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category models
 */
export interface SerializeOptions {
  /** Prefixes to use for abbreviating IRIs, if the syntax supports them. */
  readonly prefixes?: PrefixMap.PrefixMap;
  /** The base IRI used to relativise IRIs, if the syntax supports it. */
  readonly baseIri?: string;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface Serializer<Options extends SerializeOptions = SerializeOptions> {
  readonly format: Format;
  // Method syntax, as in `Parser`.
  /** Serialises quads to a complete document. */
  serialize(
    this: void,
    quads: Iterable<Term.Quad>,
    options?: Options,
  ): Effect.Effect<string, RdfSerializeError>;
  /** Serialises a stream of quads to a stream of text chunks. */
  serializeStream<E, R>(
    this: void,
    quads: Stream.Stream<Term.Quad, E, R>,
    options?: Options,
  ): Stream.Stream<string, RdfSerializeError | E, R>;
}

/**
 * Builds a `Serializer`. When `serializeStream` is not provided the stream is
 * buffered and serialised as a whole.
 *
 * @since 0.1.0
 * @category constructors
 */
export const makeSerializer = <Options extends SerializeOptions = SerializeOptions>(options: {
  readonly format: Format;
  readonly serialize: (
    quads: Iterable<Term.Quad>,
    options?: Options,
  ) => Effect.Effect<string, RdfSerializeError>;
  readonly serializeStream?: Serializer<Options>['serializeStream'];
}): Serializer<Options> => ({
  format: options.format,
  serialize: options.serialize,
  serializeStream:
    options.serializeStream ??
    (<E, R>(quads: Stream.Stream<Term.Quad, E, R>, serializeOptions?: Options) =>
      Stream.runCollect(quads).pipe(
        Effect.flatMap((all) => options.serialize(all, serializeOptions)),
        Stream.fromEffect,
      )),
});

// -----------------------------------------------------------------------------
// Codecs
// -----------------------------------------------------------------------------

/**
 * A parser and serializer for the same syntax.
 *
 * @since 0.1.0
 * @category models
 */
export interface Codec<
  ParseOpts extends ParseOptions = ParseOptions,
  SerializeOpts extends SerializeOptions = SerializeOptions,
>
  extends Parser<ParseOpts>, Serializer<SerializeOpts> {
  /** A schema transforming documents (`string`) to `Dataset`s and back. */
  readonly schema: Schema.Codec<Dataset.Dataset, string>;
}

/**
 * Combines a parser and serializer into a `Codec`.
 *
 * @since 0.1.0
 * @category constructors
 */
export const makeCodec = <ParseOpts extends ParseOptions, SerializeOpts extends SerializeOptions>(
  parser: Parser<ParseOpts>,
  serializer: Serializer<SerializeOpts>,
): Codec<ParseOpts, SerializeOpts> => ({
  format: parser.format,
  parse: parser.parse,
  parseStream: parser.parseStream,
  serialize: serializer.serialize,
  serializeStream: serializer.serializeStream,
  schema: toSchema(parser, serializer),
});

/**
 * Builds a `Schema` that decodes documents to datasets with `parser` and
 * encodes datasets with `serializer`.
 *
 * @since 0.1.0
 * @category schemas
 */
export const toSchema = (
  parser: Parser,
  serializer: Serializer,
): Schema.Codec<Dataset.Dataset, string> =>
  Schema.String.pipe(
    Schema.decodeTo(
      Dataset.DatasetSchema,
      SchemaTransformation.transformEffect({
        decode: (input: string) =>
          parser.parse(input).pipe(
            Effect.map((parseResult) => parseResult.dataset),
            Effect.mapError(
              (error) => new SchemaIssue.InvalidValue({ message: formatError(error) }, input),
            ),
          ),
        encode: (dataset: Dataset.Dataset) =>
          serializer
            .serialize(dataset)
            .pipe(
              Effect.mapError(
                (error) => new SchemaIssue.InvalidValue({ message: error.message }, dataset),
              ),
            ),
      }),
    ),
  );

/**
 * Formats a parse error with its position.
 *
 * @since 0.1.0
 * @category errors
 */
export const formatError = (error: RdfParseError): string =>
  error.line !== undefined
    ? `${error.format} parse error at line ${error.line}${error.column !== undefined ? `, column ${error.column}` : ''}: ${error.message}`
    : `${error.format} parse error: ${error.message}`;

// -----------------------------------------------------------------------------
// Registry
// -----------------------------------------------------------------------------

/**
 * A registry of available parsers and serializers, used for media-type
 * lookup and HTTP content negotiation.
 *
 * @since 0.1.0
 * @category services
 */
export class Formats extends Context.Service<
  Formats,
  {
    readonly parsers: ReadonlyArray<Parser>;
    readonly serializers: ReadonlyArray<Serializer>;
  }
>()('@thomasfosterau/effect-rdf/Formats') {}

/**
 * Creates a `Formats` layer from codecs, parsers and serializers.
 *
 * @since 0.1.0
 * @category layers
 */
export const layer = (
  ...entries: ReadonlyArray<Codec | Parser | Serializer>
): Layer.Layer<Formats> =>
  Layer.succeed(Formats, {
    parsers: entries.filter((entry): entry is Parser => 'parse' in entry),
    serializers: entries.filter((entry): entry is Serializer => 'serialize' in entry),
  });

const normalizeMediaType = (mediaType: string): string =>
  (mediaType.split(';')[0] ?? '').trim().toLowerCase();

/**
 * Finds a parser for a media type (parameters such as `charset` are ignored).
 *
 * @since 0.1.0
 * @category lookup
 */
export const parserFor = (
  formats: Formats['Service'],
  mediaType: string,
): Option.Option<Parser> => {
  const mt = normalizeMediaType(mediaType);
  return Option.fromNullishOr(
    formats.parsers.find((parser) => parser.format.mediaTypes.includes(mt)),
  );
};

/**
 * Finds a serializer for a media type.
 *
 * @since 0.1.0
 * @category lookup
 */
export const serializerFor = (
  formats: Formats['Service'],
  mediaType: string,
): Option.Option<Serializer> => {
  const mt = normalizeMediaType(mediaType);
  return Option.fromNullishOr(
    formats.serializers.find((serializer) => serializer.format.mediaTypes.includes(mt)),
  );
};

/**
 * Finds a parser for a file extension (with or without leading dot).
 *
 * @since 0.1.0
 * @category lookup
 */
export const parserForExtension = (
  formats: Formats['Service'],
  extension: string,
): Option.Option<Parser> => {
  const ext = extension.replace(/^\./, '').toLowerCase();
  return Option.fromNullishOr(
    formats.parsers.find((parser) => parser.format.extensions.includes(ext)),
  );
};

/**
 * Finds a serializer for a file extension (with or without leading dot).
 *
 * @since 0.1.0
 * @category lookup
 */
export const serializerForExtension = (
  formats: Formats['Service'],
  extension: string,
): Option.Option<Serializer> => {
  const ext = extension.replace(/^\./, '').toLowerCase();
  return Option.fromNullishOr(
    formats.serializers.find((serializer) => serializer.format.extensions.includes(ext)),
  );
};

/**
 * A parsed `Accept` header entry.
 *
 * @since 0.1.0
 * @category negotiation
 */
export interface AcceptEntry {
  readonly mediaType: string;
  readonly q: number;
}

/**
 * Parses an HTTP `Accept` header, sorted by preference. Entries with `q=0`
 * are kept (sorted last): they mark a range as not acceptable. A `q` outside
 * `[0, 1]` is clamped, and an unreadable one counts as `0`.
 *
 * @since 0.1.0
 * @category negotiation
 */
export const parseAccept = (header: string): ReadonlyArray<AcceptEntry> =>
  Array.sort(parseAcceptEntries(header), acceptOrder).map(({ mediaType, q: quotient }) => ({
    mediaType,
    q: quotient,
  }));

interface AcceptCandidate {
  readonly mediaType: string;
  readonly q: number;
  readonly index: number;
}

const parseAcceptEntries = (header: string): ReadonlyArray<AcceptCandidate> =>
  Array.filter(
    header.split(',').map((part, index) => {
      const [type, ...params] = part.split(';').map((text) => text.trim());
      // The last `q` parameter wins
      const quotient = Array.reduce(params, 1, (acc, param) => {
        const [key, value] = param.split('=').map((text) => text.trim());
        return key?.toLowerCase() === 'q' && value !== undefined ? Number(value) : acc;
      });
      const mediaType = (type ?? '').toLowerCase();
      return {
        mediaType,
        q: Number.isNaN(quotient) ? 0 : Math.min(1, Math.max(0, quotient)),
        index,
      };
    }),
    (entry) => entry.mediaType !== '',
  );

/** Highest quality first, then the most specific range, then header order. */
const acceptOrder: Order.Order<AcceptCandidate> = Order.combineAll([
  Order.flip(Order.mapInput(Order.Number, (acceptCandidate: AcceptCandidate) => acceptCandidate.q)),
  Order.flip(
    Order.mapInput(Order.Number, (acceptCandidate: AcceptCandidate) =>
      specificity(acceptCandidate.mediaType),
    ),
  ),
  Order.mapInput(Order.Number, (acceptCandidate: AcceptCandidate) => acceptCandidate.index),
]);

const specificity = (mt: string): number => (mt === '*/*' ? 0 : mt.endsWith('/*') ? 1 : 2);

const matchesRange = (range: string, mediaType: string): boolean =>
  range === '*/*' ||
  (range.endsWith('/*') ? mediaType.startsWith(range.slice(0, -1)) : range === mediaType);

/** The most specific range that matches, the earliest in the header among equals. */
const bestRange = (
  entries: ReadonlyArray<AcceptCandidate>,
  mediaType: string,
): Option.Option<AcceptCandidate> =>
  Array.reduce(entries, Option.none<AcceptCandidate>(), (best, entry) =>
    matchesRange(entry.mediaType, mediaType) &&
    (Option.isNone(best) || specificity(entry.mediaType) > specificity(best.value.mediaType))
      ? Option.some(entry)
      : best,
  );

/**
 * Selects the best of `available` media types for an `Accept` header
 * (RFC 9110 §12.5.1). Each available type takes the quality of the most
 * specific range that matches it, so a `text/turtle;q=0` entry excludes
 * Turtle even beside a wildcard; types with quality `0`, or matched by no
 * range, are not acceptable.
 * Ties go to the more specific range, then to the range listed first, then
 * to the order of `available`. Returns the first available type when the
 * header is empty or absent.
 *
 * @since 0.1.0
 * @category negotiation
 */
export const negotiate = (
  accept: Option.Option<string>,
  available: ReadonlyArray<string>,
): Option.Option<string> => {
  if (!Array.isReadonlyArrayNonEmpty(available)) return Option.none();
  const header = Option.getOrElse(accept, () => '');
  if (header.trim() === '') return Option.some(available[0]);
  const entries = parseAcceptEntries(header);
  const candidates = Array.getSomes(
    available.map((type, index) =>
      bestRange(entries, (type.split(';')[0] ?? '').trim().toLowerCase()).pipe(
        Option.filter((range) => range.q > 0),
        Option.map((range): Candidate => ({ type, index, q: range.q, range })),
      ),
    ),
  );
  return Option.map(
    Array.head(Array.sort(candidates, candidateOrder)),
    (candidate) => candidate.type,
  );
};

interface Candidate {
  readonly type: string;
  readonly index: number;
  readonly q: number;
  readonly range: AcceptCandidate;
}

const candidateOrder: Order.Order<Candidate> = Order.combineAll([
  Order.flip(Order.mapInput(Order.Number, (candidate: Candidate) => candidate.q)),
  Order.flip(
    Order.mapInput(Order.Number, (candidate: Candidate) => specificity(candidate.range.mediaType)),
  ),
  Order.mapInput(Order.Number, (candidate: Candidate) => candidate.range.index),
  Order.mapInput(Order.Number, (candidate: Candidate) => candidate.index),
]);

/**
 * Generates a fresh blank node label prefix for a parsed document.
 *
 * @since 0.1.0
 * @category utils
 */
export const freshBlankNodePrefix = (): string => `b${(documentCounter++).toString(36)}_`;

let documentCounter = 0;

/**
 * Mints the blank node label prefix of each parsed document.
 *
 * @since 0.7.0
 * @category models
 */
export interface BlankNodePrefixes {
  readonly next: () => string;
}

/**
 * The `BlankNodePrefixes` the parsers read when a call gives no
 * `blankNodePrefix`. The default is {@link freshBlankNodePrefix}'s
 * process-wide counter; provide {@link makeBlankNodePrefixes} for labels that
 * don't depend on what ran earlier in the process.
 *
 * @example
 * ```ts
 * import * as assert from 'node:assert'
 * import { Effect } from 'effect'
 * import { Serialization } from '@thomasfosterau/effect-rdf'
 *
 * const program = Serialization.blankNodePrefix().pipe(
 *   Effect.provideService(Serialization.BlankNodePrefixes, Serialization.makeBlankNodePrefixes()),
 * )
 * assert.strictEqual(Effect.runSync(program), 'b0_')
 * ```
 *
 * @since 0.7.0
 * @category services
 */
export const BlankNodePrefixes: Context.Reference<BlankNodePrefixes> =
  Context.Reference<BlankNodePrefixes>(
    '@thomasfosterau/effect-rdf/Serialization/BlankNodePrefixes',
    {
      defaultValue: () => ({ next: freshBlankNodePrefix }),
    },
  );

/**
 * A `BlankNodePrefixes` with its own counter from `b0_`, so the same
 * documents parsed in the same order get the same labels.
 *
 * @since 0.7.0
 * @category constructors
 */
export const makeBlankNodePrefixes = (): BlankNodePrefixes => {
  let count = 0;
  return { next: () => `b${(count++).toString(36)}_` };
};

/**
 * The blank node label prefix for one document: `options.blankNodePrefix`
 * when given, otherwise the next from `BlankNodePrefixes`.
 *
 * @since 0.7.0
 * @category utils
 */
export const blankNodePrefix = (options?: {
  readonly blankNodePrefix?: string;
}): Effect.Effect<string> =>
  options?.blankNodePrefix === undefined
    ? Effect.map(Effect.service(BlankNodePrefixes), (prefixes) => prefixes.next())
    : Effect.succeed(options.blankNodePrefix);

// -----------------------------------------------------------------------------
// Bytes
// -----------------------------------------------------------------------------

/**
 * Options for reading bytes: a parser's options plus the text encoding.
 *
 * @since 0.1.0
 * @category models
 */
export interface BytesOptions {
  /**
   * The character encoding of the input, as in a `charset` media-type
   * parameter. Defaults to UTF-8, which is validated strictly; a leading byte
   * order mark is dropped.
   */
  readonly charset?: string;
}

const decodeFailure = (format: Format, failure: TextDecoder.DecodeFailure): RdfParseError =>
  new RdfParseError({
    format: format.name,
    message: failure.message,
    line: failure.line,
    column: failure.column,
  });

/**
 * Parses a stream of bytes (from `FileSystem.stream`, an HTTP body, a socket
 * or a child process) into a stream of quads. The bytes are decoded as UTF-8
 * by default (or as `options.charset`), across chunk boundaries; ill-formed
 * input fails with an `RdfParseError` at the line and column of the bad
 * byte, never a defect.
 *
 * @since 0.1.0
 * @category parsing
 */
export const parseBytes = <Options extends ParseOptions, E, R>(
  parser: Parser<Options>,
  input: Stream.Stream<Uint8Array, E, R>,
  options?: Options & BytesOptions,
): Stream.Stream<Term.Quad, RdfParseError | E, R> =>
  Stream.suspend(() => {
    const decoder = TextDecoder.make(options?.charset);
    const step = (result: string | TextDecoder.DecodeFailure) =>
      TextDecoder.isFailure(result)
        ? Effect.fail(decodeFailure(parser.format, result))
        : Effect.succeed(result);
    const text = input.pipe(
      Stream.mapEffect((chunk) => step(decoder.push(chunk))),
      Stream.concat(Stream.fromEffect(Effect.suspend(() => step(decoder.end())))),
      Stream.filter((chunk) => chunk !== ''),
    );
    return parser.parseStream(text, options);
  });

/**
 * Decodes a complete document's bytes as `parseBytes` does, then parses it
 * with `parser.parse` (so the result keeps the document's prefixes and base).
 *
 * @since 0.1.0
 * @category parsing
 */
export const parseBytesDocument = <Options extends ParseOptions>(
  parser: Parser<Options>,
  input: Uint8Array,
  options?: Options & BytesOptions,
): Effect.Effect<ParseResult, RdfParseError> =>
  Effect.suspend(() => {
    const decoder = TextDecoder.make(options?.charset);
    const body = decoder.push(input);
    if (TextDecoder.isFailure(body)) return Effect.fail(decodeFailure(parser.format, body));
    const rest = decoder.end();
    if (TextDecoder.isFailure(rest)) return Effect.fail(decodeFailure(parser.format, rest));
    return parser.parse(body + rest, options);
  });

/**
 * Serialises quads to a stream of UTF-8 bytes.
 *
 * @since 0.1.0
 * @category serializing
 */
export const serializeBytes = <Options extends SerializeOptions>(
  serializer: Serializer<Options>,
  quads: Iterable<Term.Quad>,
  options?: Options,
): Stream.Stream<Uint8Array, RdfSerializeError> =>
  Stream.encodeText(serializer.serializeStream(Stream.fromIterable(quads), options));

// -----------------------------------------------------------------------------
// Files
// -----------------------------------------------------------------------------

/**
 * Options for `readFile`.
 *
 * @since 0.1.0
 * @category models
 */
export interface ReadFileOptions extends ParseOptions, BytesOptions {
  /** The parser to use; otherwise one is chosen by `mediaType` or the file extension. */
  readonly parser?: Parser;
  /** A media type to find the parser by in the `Formats` service. */
  readonly mediaType?: string;
}

/**
 * Options for `writeFile`.
 *
 * @since 0.1.0
 * @category models
 */
export interface WriteFileOptions extends SerializeOptions {
  /** The serializer to use; otherwise one is chosen by `mediaType` or the file extension. */
  readonly serializer?: Serializer;
  /** A media type to find the serializer by in the `Formats` service. */
  readonly mediaType?: string;
}

const fromFormats = <A>(
  explicit: Option.Option<A>,
  lookup: (formats: Formats['Service']) => Option.Option<A>,
): Effect.Effect<Option.Option<A>> =>
  Option.isSome(explicit)
    ? Effect.succeed(explicit)
    : Effect.map(Effect.serviceOption(Formats), Option.flatMap(lookup));

/**
 * Reads an RDF file through Effect's platform-agnostic `FileSystem` (the
 * consumer provides `NodeFileSystem`, Bun or another layer). The parser is
 * `options.parser`, or is looked up in the `Formats` service by
 * `options.mediaType` or the file extension. Relative IRIs resolve against
 * the file's `file:` URL unless `options.baseIri` is given.
 *
 * @since 0.1.0
 * @category files
 */
export const readFile = (
  path: string,
  options?: ReadFileOptions,
): Effect.Effect<
  ParseResult,
  RdfParseError | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const mediaType = options?.mediaType;
    const parser = yield* fromFormats(Option.fromUndefinedOr(options?.parser), (formats) =>
      mediaType === undefined
        ? parserForExtension(formats, paths.extname(path))
        : parserFor(formats, mediaType),
    );
    if (Option.isNone(parser)) {
      return yield* new RdfParseError({
        format: 'unknown',
        message: `No parser for ${mediaType ?? path} (provide one, or a Formats layer that has one)`,
      });
    }
    const bytes = yield* fs.readFile(path);
    const baseIri =
      options?.baseIri === undefined
        ? Option.map(yield* Effect.option(paths.toFileUrl(paths.resolve(path))), (url) => url.href)
        : Option.some(options.baseIri);
    return yield* parseBytesDocument(
      parser.value,
      bytes,
      Option.match(baseIri, {
        onNone: () => ({ ...options }),
        onSome: (iri) => ({ ...options, baseIri: iri }),
      }),
    );
  });

/**
 * Writes quads to an RDF file through Effect's `FileSystem`, as UTF-8. The
 * serializer is `options.serializer`, or is looked up in the `Formats`
 * service by `options.mediaType` or the file extension.
 *
 * @since 0.1.0
 * @category files
 */
export const writeFile = (
  path: string,
  quads: Iterable<Term.Quad>,
  options?: WriteFileOptions,
): Effect.Effect<
  void,
  RdfSerializeError | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const mediaType = options?.mediaType;
    const serializer = yield* fromFormats(Option.fromUndefinedOr(options?.serializer), (formats) =>
      mediaType === undefined
        ? serializerForExtension(formats, paths.extname(path))
        : serializerFor(formats, mediaType),
    );
    if (Option.isNone(serializer)) {
      return yield* new RdfSerializeError({
        format: 'unknown',
        message: `No serializer for ${mediaType ?? path} (provide one, or a Formats layer that has one)`,
      });
    }
    return yield* Stream.run(serializeBytes(serializer.value, quads, options), fs.sink(path));
  });

// -----------------------------------------------------------------------------
// Tracing
// -----------------------------------------------------------------------------

/**
 * What a syntax's spans are named after: `<module>.<operation>` (e.g.
 * `Turtle.parse`), with the format's name and media type as attributes.
 *
 * @since 0.1.0
 * @category tracing
 */
export interface SpanTarget {
  readonly module: string;
  readonly format: Format;
}

const formatAttributes = (format: Format) => ({
  'rdf.format': format.name,
  'rdf.media_type': format.mediaType,
});

/**
 * Wraps a whole-document parse in a span named `<module>.<operation>`
 * (`operation` defaults to `parse`), with the format, media type and input
 * length in characters as attributes and the number of statements parsed
 * (`rdf.quads`, which counts a statement the document repeats each time) on
 * completion. The input text itself is never recorded.
 *
 * @since 0.1.0
 * @category tracing
 */
export const withParseSpan =
  (target: SpanTarget, input: string, operation: string = 'parse') =>
  <A extends ParseResult, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    self.pipe(
      // The statements parsed, counted without building a dataset that was not built yet
      Effect.tap((result) =>
        Effect.annotateCurrentSpan('rdf.quads', statementCount(result.dataset)),
      ),
      Effect.withSpan(`${target.module}.${operation}`, {
        attributes: { ...formatAttributes(target.format), 'rdf.input.length': input.length },
      }),
    );

/**
 * Wraps a whole-document serialisation in a span named
 * `<module>.serialize`, with the format and media type as attributes and the
 * output length in characters (`rdf.output.length`) on completion.
 *
 * @since 0.1.0
 * @category tracing
 */
export const withSerializeSpan =
  (target: SpanTarget) =>
  <E, R>(self: Effect.Effect<string, E, R>): Effect.Effect<string, E, R> =>
    self.pipe(
      Effect.tap((output) => Effect.annotateCurrentSpan('rdf.output.length', output.length)),
      Effect.withSpan(`${target.module}.serialize`, {
        attributes: formatAttributes(target.format),
      }),
    );

/**
 * Wraps a streaming parse or serialisation in a span named
 * `<module>.<operation>` (e.g. `Turtle.parseStream`) that lasts while the
 * stream runs, with the format and media type as attributes. Nothing is
 * recorded per element.
 *
 * @since 0.1.0
 * @category tracing
 */
export const withStreamSpan =
  (target: SpanTarget, operation: 'parseStream' | 'serializeStream') =>
  <A, E, R>(self: Stream.Stream<A, E, R>): Stream.Stream<A, E, R> =>
    Stream.withSpan(self, `${target.module}.${operation}`, {
      attributes: formatAttributes(target.format),
    });

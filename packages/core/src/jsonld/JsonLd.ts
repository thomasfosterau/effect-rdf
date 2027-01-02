/**
 * The JSON-LD 1.1 processor: expansion, compaction, flattening, framing and
 * conversion to and from RDF, plus a `Serialization.Codec` for the
 * `application/ld+json` media type.
 *
 * Remote documents and contexts are loaded through the `DocumentLoader`
 * service when it is provided (or through `options.documentLoader`); without
 * one, any remote reference fails with `loading remote context failed` /
 * `loading document failed`.
 *
 * @since 0.1.0
 */
import * as Dataset from '../Dataset.ts';
import * as PrefixMap from '../PrefixMap.ts';
import * as Serialization from '../Serialization.ts';
import * as Term from '../Term.ts';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import type * as Types from 'effect/Types';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as Iri from '../Iri.ts';
import * as DocumentLoader from './DocumentLoader.ts';
import * as JsonLdError from './JsonLdError.ts';
import { compactElement, compactIri } from './internal/compact.ts';
import {
  type ActiveContext,
  type Env,
  type LoadedDocument,
  NeedDocument,
  type ProcessingMode,
  expandIri,
  initialContext,
  processContext,
} from './internal/context.ts';
import { expandElement } from './internal/expand.ts';
import { flattenExpanded } from './internal/flatten.ts';
import { cleanupNull, frame as frameAlgorithm } from './internal/frame.ts';
import * as Rdf from './internal/rdf.ts';
import {
  type Json,
  type JsonObject,
  fail,
  isEmptyObject,
  isObject,
  isString,
  loop,
} from './internal/util.ts';
import { parse as parseJson } from '../internal/json.ts';
import * as Predicate from 'effect/Predicate';

/** An empty context (`{}` or `[]`), which compaction leaves out of the output. */
const isEmptyContext = (context: Json): boolean =>
  isEmptyObject(context) ||
  (globalThis.Array.isArray(context) && Array.isReadonlyArrayEmpty(context));

export type { JsonArray, JsonObjectValue, JsonValue } from './internal/json.ts';
import type { JsonObjectValue, JsonValue } from './internal/json.ts';

/**
 * The input of the JSON-LD algorithms: a JSON document (object or array), the
 * URL of a document to load, or an already loaded `RemoteDocument`.
 *
 * @since 0.1.0
 * @category models
 */
export type Input = JsonValue | DocumentLoader.RemoteDocument | object;

/**
 * Options shared by all JSON-LD algorithms (the `JsonLdOptions` of the
 * JSON-LD API).
 *
 * @since 0.1.0
 * @category options
 */
export interface Options {
  /**
   * The base IRI. Defaults to the URL of the input document, if any;
   * `Option.none()` means no base IRI. The `<base>` element of an HTML
   * document is resolved against it.
   */
  readonly base?: Option.Option<string>;
  /** `json-ld-1.1` (default) or `json-ld-1.0`. */
  readonly processingMode?: ProcessingMode;
  /** A context to apply before expanding the input. */
  readonly expandContext?: unknown;
  /** Process map entries in lexicographical order. Defaults to `false`. */
  readonly ordered?: boolean;
  /** Replace single-element arrays by their element. Defaults to `true`. */
  readonly compactArrays?: boolean;
  /** Make IRIs relative to the base IRI when compacting. Defaults to `true`. */
  readonly compactToRelative?: boolean;
  /** Extract all JSON-LD script elements from HTML input. */
  readonly extractAllScripts?: boolean;
  /**
   * A document loader to use instead of the `DocumentLoader` service from
   * the environment.
   */
  readonly documentLoader?: DocumentLoader.Loader;
}

/**
 * How `toRdf` represents a value's base direction (`@direction`), and how
 * `fromRdf` reads it back: JSON-LD 1.1's `i18n-datatype` and
 * `compound-literal`, or RDF 1.2's directional language-tagged strings.
 *
 * @since 0.2.0
 * @category options
 */
export type RdfDirection = 'i18n-datatype' | 'compound-literal' | 'rdf-1.2';

/**
 * Options for `toRdf`.
 *
 * @since 0.1.0
 * @category options
 */
export interface ToRdfOptions extends Options {
  /**
   * How to represent `@direction`: as `i18n-datatype` literals, as
   * `compound-literal` blank nodes, as RDF 1.2 directional language-tagged
   * strings (`rdf-1.2`, `rdf:dirLangString`), or not at all (default).
   *
   * `rdf-1.2` follows the JSON-LD 1.2 draft, not yet a Recommendation; a
   * `@direction` without `@language` is dropped, as RDF 1.2 has no directional
   * string without a language.
   */
  readonly rdfDirection?: RdfDirection;
  /**
   * Generalized RDF (blank node predicates) cannot be represented by the
   * core term model; such triples are always dropped.
   */
  readonly produceGeneralizedRdf?: boolean;
}

/**
 * Options for `fromRdf`.
 *
 * @since 0.1.0
 * @category options
 */
export interface FromRdfOptions {
  readonly processingMode?: ProcessingMode;
  readonly ordered?: boolean;
  /** Convert `xsd:boolean`, `xsd:integer` and `xsd:double` to native JSON values. */
  readonly useNativeTypes?: boolean;
  /** Keep `rdf:type` as a regular property instead of `@type`. */
  readonly useRdfType?: boolean;
  /**
   * How `@direction` was represented: `i18n-datatype` literals become
   * `@direction` again. Directional language-tagged strings
   * (`rdf:dirLangString`) always do, in every mode.
   */
  readonly rdfDirection?: RdfDirection;
}

/**
 * Options for `frame`.
 *
 * @since 0.1.0
 * @category options
 */
export interface FrameOptions extends Options {
  /** The default `@embed` flag: `@once` (default), `@always`, `@never` or `@link`. */
  readonly embed?: '@once' | '@always' | '@never' | '@link';
  /** The default `@explicit` flag. */
  readonly explicit?: boolean;
  /** The default `@omitDefault` flag. */
  readonly omitDefault?: boolean;
  /** The default `@requireAll` flag. */
  readonly requireAll?: boolean;
  /** Omit `@graph` when the result is a single node. Defaults to `false` in 1.1. */
  readonly omitGraph?: boolean;
}

// -----------------------------------------------------------------------------
// Driver
// -----------------------------------------------------------------------------

type DocResult = Result.Result<LoadedDocument, JsonLdError.JsonLdError>;

const getLoader = (options?: Options) =>
  options?.documentLoader !== undefined
    ? Effect.succeed(options.documentLoader)
    : Effect.map(Effect.serviceOption(DocumentLoader.DocumentLoader), (option) =>
        Option.getOrElse(option, () => DocumentLoader.none),
      );

/**
 * The environment of one algorithm run: documents come from `docs`, and a
 * document not loaded yet aborts the run with `NeedDocument`.
 */
const makeEnv = (
  docs: MutableHashMap.MutableHashMap<string, DocResult>,
  options?: Options,
): Env => ({
  processingMode: options?.processingMode ?? 'json-ld-1.1',
  contextCache: new Map(),
  load: (url) => {
    const hit = MutableHashMap.get(docs, url);
    if (Option.isNone(hit)) throw new NeedDocument(url);
    if (Result.isFailure(hit.value)) throw hit.value.failure;
    return hit.value.success;
  },
});

/**
 * Runs the algorithm once. A `NeedDocument` or `JsonLdError` it throws is the
 * failure; anything else is a bug and propagates (a defect in `run`).
 */
/** Whether `entry` is the engine's stack overflow (V8 and JavaScriptCore throw a `RangeError`). */
const isStackOverflow = (entry: unknown): boolean =>
  entry instanceof RangeError && /call stack/i.test(entry.message);

const attempt = <A>(
  transform: (env: Env) => A,
  env: Env,
): Result.Result<A, NeedDocument | JsonLdError.JsonLdError> =>
  Result.try({
    try: () => transform(env),
    catch: (entry) => {
      if (entry instanceof NeedDocument || JsonLdError.isJsonLdError(entry)) return entry;
      // The algorithms recurse over the input's structure, so input nested deeper than the
      // stack allows overflows it: a typed failure, as for every other untrusted-input limit.
      if (isStackOverflow(entry)) {
        return JsonLdError.make('maximum nesting exceeded', 'the input is nested too deeply');
      }
      throw entry;
    },
  });

/**
 * Runs a pure algorithm, loading documents on demand: when the algorithm
 * needs a document that has not been loaded yet it aborts with
 * `NeedDocument`, the document is loaded, and the algorithm is restarted.
 */
const run = <A>(
  transform: (env: Env) => A,
  options?: Options,
): Effect.Effect<A, JsonLdError.JsonLdError> =>
  Effect.gen(function* () {
    const loader = yield* getLoader(options);
    const docs = MutableHashMap.empty<string, DocResult>();
    const env = makeEnv(docs, options);
    // Re-run `f` until it no longer stops on a document it has not seen: each
    // stop loads that one document into `docs`, which `f` reads on the next run.
    const go: Effect.Effect<A, JsonLdError.JsonLdError> = Effect.suspend(() => {
      const step = attempt(transform, env);
      if (Result.isSuccess(step)) return Effect.succeed(step.success);
      const failure = step.failure;
      if (!(failure instanceof NeedDocument)) return Effect.fail(failure);
      return Effect.flatMap(
        Effect.result(
          loader.load(failure.url, { profile: 'http://www.w3.org/ns/json-ld#context' }),
        ),
        (result) => {
          MutableHashMap.set(docs, failure.url, result);
          return go;
        },
      );
    });
    return yield* go;
  });

interface ResolvedInput {
  readonly document: Json;
  /** The URL of the document, which is the base IRI unless one is given. */
  readonly documentUrl: Option.Option<string>;
  /** The `href` of the `<base>` element of an HTML document. */
  readonly htmlBase: Option.Option<string>;
  /** A context referenced by an HTTP `Link` header. */
  readonly contextUrl: Option.Option<string>;
}

const isRemoteDocument = (input: unknown): input is DocumentLoader.RemoteDocument =>
  isObject(input) && Predicate.isString(input['documentUrl']) && 'document' in input;

const resolvedRemote = (doc: DocumentLoader.RemoteDocument): ResolvedInput => ({
  document: doc.document,
  documentUrl: Option.some(doc.documentUrl),
  htmlBase: Option.fromUndefinedOr(doc.htmlBase),
  contextUrl: Option.fromUndefinedOr(doc.contextUrl),
});

/** Resolves an input (an `Input`, or a frame, which is any JSON-LD input). */
const resolveInput = (
  input: unknown,
  options?: Options,
): Effect.Effect<ResolvedInput, JsonLdError.JsonLdError> =>
  Effect.gen(function* () {
    if (isString(input)) {
      const loader = yield* getLoader(options);
      const doc = yield* loader
        .load(input, options?.extractAllScripts === true ? { extractAllScripts: true } : {})
        .pipe(
          Effect.mapError((error) =>
            error.code === 'loading document failed' ||
            error.code === 'multiple context link headers' ||
            error.code === 'invalid script element'
              ? error
              : JsonLdError.make('loading document failed', error.message),
          ),
        );
      return resolvedRemote(doc);
    }

    if (isRemoteDocument(input)) return resolvedRemote(input);
    return {
      document: input,
      documentUrl: Option.none(),
      htmlBase: Option.none(),
      contextUrl: Option.none(),
    };
  });

/** The `base` option for `input`: an HTML `<base>` element is resolved against it. */
const baseOption = (input: ResolvedInput, base: Option.Option<string>): Option.Option<string> =>
  Option.map(base, (iri) =>
    Option.match(input.htmlBase, {
      onNone: () => iri,
      onSome: (href) => Iri.resolve(href, iri),
    }),
  );

/** The base IRI of `input`: the `base` option when given, else the document URL. */
const baseOf = (input: ResolvedInput, options?: Options): Option.Option<string> =>
  options?.base === undefined ? input.documentUrl : baseOption(input, options.base);

const expandSync = (
  env: Env,
  input: ResolvedInput,
  frameExpansion: boolean,
  options?: Options,
): Array<JsonObject> => {
  const base = baseOf(input, options);
  let active: ActiveContext = initialContext(base);
  if (options?.expandContext !== undefined && options.expandContext !== null) {
    // `expandContext` is a JSON value supplied by the caller.
    let ctx: Json = options.expandContext;
    if (isObject(ctx) && '@context' in ctx) ctx = ctx['@context'];
    active = processContext(env, active, ctx, active.originalBase);
  }
  if (Option.isSome(input.contextUrl)) {
    const contextUrl = input.contextUrl.value;
    active = processContext(env, active, contextUrl, Option.some(contextUrl));
  }
  let expanded = expandElement(
    env,
    active,
    Option.none(),
    input.document,
    Option.orElse(input.documentUrl, () => base),
    {
      frameExpansion,
      ordered: options?.ordered ?? false,
    },
  );
  if (isObject(expanded) && Record.keys(expanded).length === 1 && '@graph' in expanded) {
    expanded = expanded['@graph'];
  }
  if (expanded === null || expanded === undefined) expanded = [];
  if (!globalThis.Array.isArray(expanded)) expanded = [expanded];
  return expanded;
};

/**
 * The base IRI compaction makes IRIs relative to: the `base` option when it names one, else
 * the document URL when `compactToRelative`.
 */
const compactionBase = (
  input: ResolvedInput,
  compactToRelative: boolean,
  options?: Options,
): Option.Option<string> =>
  Option.orElse(baseOption(input, options?.base ?? Option.none()), () =>
    compactToRelative ? input.documentUrl : Option.none(),
  );

/** `compacted` with `context` as its `@context`, unless the context is empty. */
const withContext = (context: Json, compacted: JsonObject): JsonObject =>
  context === null || context === undefined || isEmptyContext(context)
    ? compacted
    : { '@context': context, ...compacted };

/** Compacts `expanded`; with `keepGraph` the nodes stay in `@graph`, even when there are none or one. */
const compactSync = (
  env: Env,
  expanded: Json,
  context: Json,
  input: ResolvedInput,
  keepGraph: boolean,
  options?: Options,
): JsonObject => {
  if (isObject(context) && '@context' in context) context = context['@context'];
  const compactToRelative = options?.compactToRelative ?? true;
  const base = compactionBase(input, compactToRelative, options);
  const contextBase = isString(context)
    ? Option.some(context)
    : compactionBase(input, true, options);
  let active = initialContext(base);
  active = processContext(env, active, context ?? null, contextBase);
  const compactOptions = {
    compactArrays: options?.compactArrays ?? true,
    ordered: options?.ordered ?? false,
    compactToRelative,
  };
  let compacted = compactElement(env, active, Option.none(), expanded, compactOptions);
  if (keepGraph && isObject(compacted)) compacted = [compacted];
  if (globalThis.Array.isArray(compacted)) {
    compacted =
      Array.isReadonlyArrayEmpty(compacted) && !keepGraph
        ? {}
        : { [compactIri(env, active, '@graph', null, true, false, compactOptions)]: compacted };
  }
  return withContext(context, compacted ?? {});
};

// -----------------------------------------------------------------------------
// API
// -----------------------------------------------------------------------------

/**
 * Expands a JSON-LD document (JSON-LD 1.1 API, Expansion Algorithm).
 *
 * @since 0.1.0
 * @category algorithms
 */
export const expand = (
  input: Input,
  options?: Options,
): Effect.Effect<Array<JsonObjectValue>, JsonLdError.JsonLdError> =>
  Effect.flatMap(resolveInput(input, options), (resolved) =>
    run((env) => expandSync(env, resolved, false, options), options),
  ).pipe(Effect.withSpan('JsonLd.expand'));

/**
 * Compacts a JSON-LD document against a context (JSON-LD 1.1 API,
 * Compaction Algorithm). The context may be a context definition, an array
 * of contexts, an IRI, or a document with an `@context` entry.
 *
 * @since 0.1.0
 * @category algorithms
 */
export const compact = (
  input: Input,
  context: unknown,
  options?: Options,
): Effect.Effect<JsonObjectValue, JsonLdError.JsonLdError> =>
  Effect.flatMap(resolveInput(input, options), (resolved) =>
    run((env) => {
      const expanded = expandSync(env, resolved, false, { ...options, ordered: false });
      return compactSync(env, expanded, context, resolved, false, options);
    }, options),
  ).pipe(Effect.withSpan('JsonLd.compact'));

/**
 * Flattens a JSON-LD document (JSON-LD 1.1 API, Flattening Algorithm),
 * optionally compacting the result. The compacted nodes are always in
 * `@graph`, however many there are.
 *
 * @since 0.1.0
 * @category algorithms
 */
export const flatten = (
  input: Input,
  context?: unknown,
  options?: Options,
): Effect.Effect<JsonValue, JsonLdError.JsonLdError> =>
  Effect.flatMap(resolveInput(input, options), (resolved) =>
    run((env) => {
      const expanded = expandSync(env, resolved, false, options);
      const flattened = flattenExpanded(expanded, options?.ordered ?? false);
      if (context === undefined || context === null) return flattened;
      return compactSync(env, flattened, context, resolved, true, options);
    }, options),
  ).pipe(Effect.withSpan('JsonLd.flatten'));

/**
 * Frames a JSON-LD document (JSON-LD 1.1 Framing).
 *
 * @since 0.1.0
 * @category algorithms
 */
export const frame = (
  input: Input,
  frameInput: unknown,
  options?: FrameOptions,
): Effect.Effect<JsonObjectValue, JsonLdError.JsonLdError> =>
  Effect.gen(function* () {
    const resolved = yield* resolveInput(input, options);
    // A frame is a JSON-LD input (document, URL or object), as `resolveInput` takes.
    const resolvedFrame = yield* resolveInput(frameInput, options);
    return yield* run((env) => frameSync(env, resolved, resolvedFrame, options), options);
  }).pipe(Effect.withSpan('JsonLd.frame'));

/** The `@context` entry of a document (`null` when it has none). */
const contextOf = (document: JsonObject): Json => document['@context'] ?? null;

const frameSync = (
  env: Env,
  resolved: ResolvedInput,
  resolvedFrame: ResolvedInput,
  options?: FrameOptions,
): JsonObject => {
  const frameDocument: Json = resolvedFrame.document;
  if (!isObject(frameDocument) && !globalThis.Array.isArray(frameDocument)) {
    return fail('invalid frame', 'a frame must be a JSON object');
  }
  const context: Json = isObject(frameDocument) ? contextOf(frameDocument) : null;
  const base = baseOf(resolved, options);
  const frameBase = Option.orElse(resolvedFrame.documentUrl, () => base);
  const frameContext = processContext(env, initialContext(frameBase), context, frameBase);
  const merged = !(
    isObject(frameDocument) &&
    Record.keys(frameDocument).some((key) =>
      Option.contains(expandIri(env, frameContext, key, true), '@graph'),
    )
  );
  const expanded = expandSync(env, resolved, false, { ...options, ordered: false });
  const expandedFrame = expandSync(env, resolvedFrame, true, { ...options, ordered: false });
  const is11 = env.processingMode !== 'json-ld-1.0';
  const framed = frameAlgorithm(expanded, expandedFrame, {
    embed: options?.embed ?? '@once',
    explicit: options?.explicit ?? false,
    omitDefault: options?.omitDefault ?? false,
    requireAll: options?.requireAll ?? false,
    ordered: options?.ordered ?? false,
    merged,
    is11,
  });
  const compactToRelative = options?.compactToRelative ?? true;
  let active = initialContext(compactionBase(resolved, compactToRelative, options));
  active = processContext(env, active, context, frameBase);
  const compactOptions = {
    compactArrays: options?.compactArrays ?? true,
    ordered: options?.ordered ?? false,
    compactToRelative,
  };
  const omitGraph = options?.omitGraph ?? is11;
  let compacted = compactElement(env, active, Option.none(), framed, compactOptions);
  if (omitGraph && globalThis.Array.isArray(compacted)) {
    if (compacted.length === 1 && compactOptions.compactArrays) compacted = compacted[0];
  } else if (!omitGraph && isObject(compacted)) {
    compacted = [compacted];
  }
  if (globalThis.Array.isArray(compacted)) {
    const graphKey = compactIri(env, active, '@graph', null, true, false, compactOptions);
    compacted = { [graphKey]: compacted };
  }
  return cleanupNull(withContext(context, compacted ?? {}));
};

/**
 * Converts a JSON-LD document to an RDF dataset (Deserialize JSON-LD to RDF
 * Algorithm).
 *
 * @since 0.1.0
 * @category algorithms
 */
export const toRdf = (
  input: Input,
  options?: ToRdfOptions,
): Effect.Effect<Dataset.Dataset, JsonLdError.JsonLdError> =>
  Effect.map(toQuads(input, options), Dataset.fromIterable);

/**
 * Like `toRdf`, but returns the quads in document order.
 *
 * @since 0.1.0
 * @category algorithms
 */
export const toQuads = (
  input: Input,
  options?: ToRdfOptions,
): Effect.Effect<ReadonlyArray<Term.Quad>, JsonLdError.JsonLdError> =>
  quadsOf(input, options).pipe(
    Effect.tap((quads) => Effect.annotateCurrentSpan('rdf.quads', quads.length)),
    Effect.withSpan('JsonLd.toRdf'),
  );

/** `toQuads` over any parsed JSON document. */
const quadsOf = (
  input: unknown,
  options?: ToRdfOptions,
): Effect.Effect<ReadonlyArray<Term.Quad>, JsonLdError.JsonLdError> =>
  Effect.flatMap(resolveInput(input, options), (resolved) =>
    run((env) => {
      const expanded = expandSync(env, resolved, false, options);
      return Rdf.toRdf(expanded, {
        produceGeneralizedRdf: options?.produceGeneralizedRdf ?? false,
        rdfDirection: Option.fromNullishOr(options?.rdfDirection),
      });
    }, options),
  );

/**
 * Converts RDF quads to expanded JSON-LD (Serialize RDF as JSON-LD
 * Algorithm).
 *
 * @since 0.1.0
 * @category algorithms
 */
export const fromRdf = (
  quads: Iterable<Term.Quad>,
  options?: FromRdfOptions,
): Effect.Effect<Array<JsonObjectValue>, JsonLdError.JsonLdError> =>
  Effect.try({
    try: () =>
      Rdf.fromRdf(quads, {
        rdfDirection: Option.fromNullishOr(options?.rdfDirection),
        useNativeTypes: options?.useNativeTypes ?? false,
        useRdfType: options?.useRdfType ?? false,
        ordered: options?.ordered ?? false,
        processingMode: options?.processingMode ?? 'json-ld-1.1',
      }),
    catch: (entry) =>
      JsonLdError.isJsonLdError(entry)
        ? entry
        : JsonLdError.make('invalid JSON literal', String(entry)),
  }).pipe(Effect.withSpan('JsonLd.fromRdf'));

// -----------------------------------------------------------------------------
// Codec
// -----------------------------------------------------------------------------

/**
 * The JSON-LD format.
 *
 * @since 0.1.0
 * @category formats
 */
export const format: Serialization.Format = Serialization.makeFormat({
  name: 'JSON-LD',
  mediaType: 'application/ld+json',
  extensions: ['jsonld'],
  datasets: true,
});

// Spans are named `JsonLd.parse`, `JsonLd.serialize`.
const trace: Serialization.SpanTarget = { module: 'JsonLd', format };

/**
 * Options for parsing JSON-LD documents to RDF.
 *
 * @since 0.1.0
 * @category options
 */
export interface ParseOptions extends Serialization.ParseOptions, ToRdfOptions {}

/**
 * Options for serialising RDF as JSON-LD.
 *
 * @since 0.1.0
 * @category options
 */
export interface SerializeOptions extends Serialization.SerializeOptions, FromRdfOptions {
  /** A context to compact the output with. */
  readonly context?: unknown;
  /** Replace single-element arrays by their element. Defaults to `true`. */
  readonly compactArrays?: boolean;
  /** JSON indentation. Defaults to 2; use 0 for compact output. */
  readonly indent?: number;
  readonly documentLoader?: DocumentLoader.Loader;
}

/** The options `serialize` compacts with. */
const compactOptionsOf = (options?: SerializeOptions): Options => {
  const out: Types.Mutable<Options> = { base: Option.fromUndefinedOr(options?.baseIri) };
  if (options?.compactArrays !== undefined) out.compactArrays = options.compactArrays;
  if (options?.processingMode !== undefined) out.processingMode = options.processingMode;
  if (options?.documentLoader !== undefined) out.documentLoader = options.documentLoader;
  return out;
};

// A sticky scanner for `jsonErrorOffset`: JSON whitespace.
const JSON_WS = /[ \t\n\r]*/y;

/** Finds the offset of the first JSON syntax error in `input`. */
const jsonErrorOffset = (input: string): number => {
  let index = 0;
  const scan = (re: RegExp) => {
    re.lastIndex = index;
    re.exec(input);
    index = re.lastIndex;
  };
  const ws = () => scan(JSON_WS);
  const stop = (): never => {
    throw index;
  };
  const literal = (word: string) => {
    if (input.startsWith(word, index)) index += word.length;
    else stop();
  };
  const string = () => {
    index++;
    // One character (or escape) per step, up to the closing quote.
    loop(true, () => {
      if (index >= input.length || input[index] === '"') return Option.none();
      if (input[index] === '\\') index++;
      else if (input.charCodeAt(index) < 0x20) stop();
      index++;
      return Option.some(true);
    });
    if (index >= input.length) stop();
    index++;
  };
  const value = (): void => {
    ws();
    const inputEntry = input[index];
    if (inputEntry === '{' || inputEntry === '[') {
      const close = inputEntry === '{' ? '}' : ']';
      index++;
      ws();
      if (input[index] === close) {
        index++;
        return;
      }
      // One member per step, until the closing bracket.
      loop(true, () => {
        if (inputEntry === '{') {
          ws();
          if (input[index] !== '"') stop();
          string();
          ws();
          if (input[index] !== ':') stop();
          index++;
        }
        value();
        ws();
        if (input[index] === ',') {
          index++;
          return Option.some(true);
        }
        if (input[index] !== close) stop();
        index++;
        return Option.none();
      });
    } else if (inputEntry === '"') string();
    else if (inputEntry === 't') literal('true');
    else if (inputEntry === 'f') literal('false');
    else if (inputEntry === 'n') literal('null');
    else {
      const match = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(input.slice(index));
      if (match === null || match[0] === '') stop();
      else index += match[0].length;
    }
  };
  // `stop` throws at the offending offset, which is `i`.
  return Result.merge(
    Result.try({
      try: () => {
        value();
        ws();
        return index;
      },
      catch: () => index,
    }),
  );
};

const positionOf = (input: string) => {
  const pos = jsonErrorOffset(input);
  const before = input.slice(0, pos);
  return { line: before.split('\n').length, column: pos - before.lastIndexOf('\n') };
};

/**
 * Parses a JSON-LD document into RDF.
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
            format: format.name,
            message: `invalid JSON: ${String(error)}`,
            ...positionOf(input),
          }),
      ),
    );
    const base = options?.base ?? Option.fromUndefinedOr(options?.baseIri);
    const quads = yield* quadsOf(json, { ...options, base }).pipe(
      Effect.mapError(
        (error) => new Serialization.RdfParseError({ format: format.name, message: error.message }),
      ),
    );
    const prefix = yield* Serialization.blankNodePrefix(options);

    const graph = options?.graph;
    const relabel = (term: Term.Term): Term.Term =>
      Term.isBlankNode(term) ? Term.blankNode(`${prefix}${term.value}`) : term;
    const dataset = Dataset.fromIterable(
      quads.map((quad) => {
        const relabelled = Term.mapTerms(quad, relabel);
        return graph !== undefined && Term.isDefaultGraph(relabelled.graph)
          ? Term.quad(relabelled.subject, relabelled.predicate, relabelled.object, graph)
          : relabelled;
      }),
    );
    return {
      dataset,
      prefixes: prefixesOf(json),
      baseIri: base,
    };
  }).pipe(Serialization.withParseSpan(trace, input));

const prefixesOf = (json: Json): PrefixMap.PrefixMap => {
  const entries: Array<[string, string]> = [];
  const visit = (ctx: Json): void => {
    if (globalThis.Array.isArray(ctx)) ctx.forEach(visit);
    else if (isObject(ctx)) {
      Record.keys(ctx).forEach((key) => {
        if (key.startsWith('@') || key.includes(':')) return;
        const ctxEntry = ctx[key];
        const iri = isString(ctxEntry)
          ? ctxEntry
          : isObject(ctxEntry) && isString(ctxEntry['@id'])
            ? ctxEntry['@id']
            : undefined;
        if (iri !== undefined && /[/#:]$/.test(iri) && /^[a-z][a-z0-9+.-]*:/i.test(iri)) {
          entries.push([key, iri]);
        }
      });
    }
  };
  if (isObject(json)) visit(json['@context']);
  return PrefixMap.make(entries);
};

/**
 * Serialises quads as a JSON-LD document. Without a context (and without
 * prefixes) the output is expanded JSON-LD; otherwise it is compacted with
 * the given context, extended with one term per prefix.
 *
 * @since 0.1.0
 * @category serializing
 */
export const serialize = (
  quads: Iterable<Term.Quad>,
  options?: SerializeOptions,
): Effect.Effect<string, Serialization.RdfSerializeError> =>
  Effect.gen(function* () {
    const expanded = yield* fromRdf(quads, options);
    let context: Json = options?.context ?? null;
    if (isObject(context) && '@context' in context) context = context['@context'];
    if (options?.prefixes !== undefined && HashMap.size(options.prefixes.prefixes) > 0) {
      const prefixContext: JsonObject = {};
      PrefixMap.entries(options.prefixes).forEach(([prefix, namespace]) => {
        prefixContext[prefix] = namespace;
      });
      if (options.baseIri !== undefined) prefixContext['@base'] = options.baseIri;
      context =
        context === null
          ? prefixContext
          : globalThis.Array.isArray(context)
            ? [prefixContext, ...context]
            : [prefixContext, context];
    }
    const output: Json =
      context === null ? expanded : yield* compact(expanded, context, compactOptionsOf(options));
    return yield* Schema.encodeEffect(
      Schema.fromJsonString(Schema.Unknown, { space: options?.indent ?? 2 }),
    )(output);
  }).pipe(
    Effect.mapError(
      (error) =>
        new Serialization.RdfSerializeError({ format: format.name, message: error.message }),
    ),
    Serialization.withSerializeSpan(trace),
  );

/**
 * The JSON-LD parser.
 *
 * @since 0.1.0
 * @category parsing
 */
export const parser: Serialization.Parser<ParseOptions> = Serialization.makeParser({
  format,
  parse,
});

/**
 * The JSON-LD serializer.
 *
 * @since 0.1.0
 * @category serializing
 */
export const serializer: Serialization.Serializer<SerializeOptions> = Serialization.makeSerializer({
  format,
  serialize,
});

/**
 * The JSON-LD codec.
 *
 * @since 0.1.0
 * @category codecs
 */
export const codec: Serialization.Codec<ParseOptions, SerializeOptions> = Serialization.makeCodec(
  parser,
  serializer,
);

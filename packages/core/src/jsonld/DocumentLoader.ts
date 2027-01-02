/**
 * Loading of remote JSON-LD documents and contexts.
 *
 * The `DocumentLoader` service retrieves documents by URL. Two layers are
 * provided: `layerHttp`, backed by the Effect `HttpClient` and implementing
 * the JSON-LD content-type and `Link` header rules, and `layerStatic`, which
 * serves documents from an in-memory map (useful for tests, offline use and
 * pinning well-known contexts).
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Cache from 'effect/Cache';
import * as Context from 'effect/Context';
import * as Data from 'effect/Data';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Iterable from 'effect/Iterable';
import * as Layer from 'effect/Layer';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Stream from 'effect/Stream';
import type * as Types from 'effect/Types';
import * as Headers from 'effect/http/Headers';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import type * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as Iri from '../Iri.ts';
import * as LinkHeader from './internal/linkHeader.ts';
import { parse as parseJson } from '../internal/json.ts';
import * as JsonLdError from './JsonLdError.ts';
import * as Predicate from 'effect/Predicate';

/**
 * A loaded document (the `RemoteDocument` interface of the JSON-LD API).
 *
 * @since 0.1.0
 * @category models
 */
export interface RemoteDocument {
  /**
   * The final URL of the document, after redirects; for HTML with a
   * `<base href>`, that element resolved against it.
   */
  readonly documentUrl: string;
  /**
   * The `href` of an HTML document's `<base>` element, as written. The `base`
   * option of the JSON-LD algorithms resolves it in place of the URL.
   */
  readonly htmlBase?: string;
  /** The parsed JSON document. */
  readonly document: unknown;
  /** The media type of the response, without parameters. */
  readonly contentType?: string;
  /** The URL of a context referenced by an HTTP `Link` header. */
  readonly contextUrl?: string;
  /** The `profile` media type parameter, if any. */
  readonly profile?: string;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface LoadOptions {
  /** A profile to request, e.g. `http://www.w3.org/ns/json-ld#context`. */
  readonly profile?: string;
  /** Extract all JSON-LD script elements from HTML documents. */
  readonly extractAllScripts?: boolean;
}

/**
 * The service shape.
 *
 * @since 0.1.0
 * @category models
 */
export interface Loader {
  readonly load: (
    url: string,
    options?: LoadOptions,
  ) => Effect.Effect<RemoteDocument, JsonLdError.JsonLdError>;
}

/**
 * The document loader used to dereference remote documents and contexts.
 *
 * @since 0.1.0
 * @category services
 */
export class DocumentLoader extends Context.Service<DocumentLoader, Loader>()(
  '@thomasfosterau/effect-rdf/jsonld/DocumentLoader',
) {}

/**
 * A raw HTTP-like response, interpreted with `fromResponse`.
 *
 * @since 0.1.0
 * @category models
 */
export interface Response {
  /** The final URL after redirects. */
  readonly url: string;
  readonly status?: number;
  /** The `Content-Type` header. */
  readonly contentType?: string;
  /** The `Link` header value(s). */
  readonly link?: string | ReadonlyArray<string>;
  readonly body: string;
}

const CONTEXT_REL = 'http://www.w3.org/ns/json-ld#context';

/**
 * A parsed entry of an HTTP `Link` header.
 *
 * @since 0.1.0
 * @category models
 */
export interface Link {
  readonly target: string;
  readonly params: Readonly<Record<string, string>>;
}

/**
 * Parses HTTP `Link` header values (RFC 8288).
 *
 * @since 0.1.0
 * @category utils
 */
export const parseLinkHeader = (header: string | ReadonlyArray<string>): ReadonlyArray<Link> =>
  (Predicate.isString(header) ? [header] : header).flatMap(LinkHeader.parse);

/** The media type of a `Content-Type` value: lower-cased, without parameters. */
const mediaTypeOf = (contentType: Option.Option<string>): Option.Option<string> =>
  Option.map(contentType, (ct) => {
    const semicolon = ct.indexOf(';');
    return (semicolon === -1 ? ct : ct.slice(0, semicolon)).trim().toLowerCase();
  });

const PROFILE = /;\s*profile\s*=\s*("([^"]*)"|[^;\s]*)/i;

/** The `profile` parameter of a `Content-Type` value. */
const profileOf = (contentType: Option.Option<string>): Option.Option<string> =>
  Option.flatMap(contentType, (ct) => {
    const match = PROFILE.exec(ct);
    return match === null ? Option.none() : Option.fromUndefinedOr(match[2] ?? match[1]);
  });

const isJsonMediaType = (mt: Option.Option<string>): boolean =>
  Option.exists(
    mt,
    (text) =>
      text === 'application/json' || text === 'application/ld+json' || text.endsWith('+json'),
  );

const isJsonLdMediaType = (mt: Option.Option<string>): boolean =>
  Option.exists(mt, (text) => text === 'application/ld+json');

const isHtmlMediaType = (mt: Option.Option<string>): boolean =>
  Option.exists(mt, (text) => text === 'text/html' || text === 'application/xhtml+xml');

const loadingFailed = (url: string, reason: string) =>
  JsonLdError.make('loading document failed', `${url}: ${reason}`);

/**
 * The result of interpreting a response: either a document, or a redirect
 * to an alternate JSON-LD representation.
 *
 * @since 0.1.0
 * @category models
 */
export type Interpreted =
  | { readonly _tag: 'Document'; readonly document: RemoteDocument }
  | { readonly _tag: 'Alternate'; readonly url: string };

/**
 * Interprets a response following the JSON-LD rules for media types and
 * `Link` headers (JSON-LD 1.1 API §9.4, LoadDocumentCallback).
 *
 * @since 0.1.0
 * @category constructors
 */
export const fromResponse = (
  response: Response,
  options?: LoadOptions,
): Effect.Effect<Interpreted, JsonLdError.JsonLdError> =>
  Effect.suspend((): Effect.Effect<Interpreted, JsonLdError.JsonLdError> => {
    if (response.status !== undefined && (response.status < 200 || response.status >= 300)) {
      return Effect.fail(loadingFailed(response.url, `HTTP status ${response.status}`));
    }
    const contentType = Option.fromUndefinedOr(response.contentType);
    const mt = mediaTypeOf(contentType);
    const links = response.link === undefined ? [] : parseLinkHeader(response.link);
    if (!isJsonLdMediaType(mt) && !isJsonMediaType(mt)) {
      const alternate = links.find(
        (link) =>
          link.params['rel']?.split(/\s+/).includes('alternate') === true &&
          link.params['type'] === 'application/ld+json',
      );
      if (alternate !== undefined) {
        return Effect.succeed({
          _tag: 'Alternate' as const,
          url: Iri.resolve(alternate.target, response.url),
        });
      }
    }
    const contextLinks =
      !isJsonLdMediaType(mt) && isJsonMediaType(mt)
        ? links.filter((link) => link.params['rel']?.split(/\s+/).includes(CONTEXT_REL) === true)
        : [];
    if (contextLinks.length > 1) {
      return Effect.fail(JsonLdError.make('multiple context link headers', response.url));
    }
    const contextUrl = Option.map(Array.head(contextLinks), (link) =>
      Iri.resolve(link.target, response.url),
    );
    const withHeaders = (document: RemoteDocument): RemoteDocument => {
      const out: Types.Mutable<RemoteDocument> = { ...document };
      if (Option.isSome(mt)) out.contentType = mt.value;
      if (Option.isSome(contextUrl)) out.contextUrl = contextUrl.value;
      return out;
    };
    if (isHtmlMediaType(mt)) {
      return Effect.map(extractHtml(response.body, response.url, options), (remoteDocument) => ({
        _tag: 'Document' as const,
        document: withHeaders(remoteDocument),
      }));
    }
    if (!isJsonMediaType(mt)) {
      return Effect.fail(
        loadingFailed(
          response.url,
          `unsupported content type ${String(Option.getOrUndefined(mt))}`,
        ),
      );
    }
    return parseJson(response.body).pipe(
      Result.map((document) => ({
        _tag: 'Document' as const,
        document: withHeaders(
          Option.match(profileOf(contentType), {
            onNone: () => ({ documentUrl: response.url, document }),
            onSome: (profile) => ({ documentUrl: response.url, document, profile }),
          }),
        ),
      })),
      Result.mapError((error) => loadingFailed(response.url, `invalid JSON: ${String(error)}`)),
      Effect.fromResult,
    );
  });

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, entry: string) => {
    if (entry.startsWith('#x')) return String.fromCodePoint(parseInt(entry.slice(2), 16));
    if (entry.startsWith('#')) return String.fromCodePoint(parseInt(entry.slice(1), 10));
    // The pattern admits only the named entities in `ENTITIES`.
    return ENTITIES[entry] ?? '';
  });

type Attributes = MutableHashMap.MutableHashMap<string, string>;

/** An element's attributes, by lower-cased name. */
const attributes = (tag: string): Attributes => {
  const out: Attributes = MutableHashMap.empty();
  const body = tag.replace(/^<\s*[^\s>]+/, '').replace(/\/?>$/, '');
  Iterable.forEach(
    body.matchAll(/([^\s=/>]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g),
    (match) => {
      const name = match[1];
      if (name !== undefined) {
        MutableHashMap.set(
          out,
          name.toLowerCase(),
          decodeEntities(match[3] ?? match[4] ?? match[5] ?? ''),
        );
      }
    },
  );
  return out;
};

const attribute = (attrs: Attributes, name: string): Option.Option<string> =>
  MutableHashMap.get(attrs, name);

interface ScriptElement {
  readonly attrs: Attributes;
  readonly content: string;
}

// The `<script>` elements of an HTML document, in one linear scan: each search
// starts where the last one ended, and a tag without its `</script>` ends the
// scan (a backtracking regex was quadratic in unclosed tags).
const scriptElements = (html: string): ReadonlyArray<ScriptElement> => {
  const open = /<script(?=[\s>])/gi;
  const close = /<\/script\s*>/gi;
  return Array.unfold(0, (from) => {
    open.lastIndex = from;
    const start = open.exec(html);
    if (start === null) return Option.none();
    const end = html.indexOf('>', start.index);
    if (end === -1) return Option.none();
    close.lastIndex = end + 1;
    const closing = close.exec(html);
    if (closing === null) return Option.none();
    const element: ScriptElement = {
      attrs: attributes(html.slice(start.index, end + 1)),
      content: html.slice(end + 1, closing.index),
    };
    return Option.some([element, closing.index + closing[0].length] as const);
  });
};

const parseScript = (content: string) =>
  Result.mapError(parseJson(content), (error) =>
    JsonLdError.make('invalid script element', String(error)),
  );

/**
 * Extracts embedded JSON-LD from an HTML document (`<script
 * type="application/ld+json">` elements), honouring a fragment identifier
 * that selects a script by `id`, and the HTML `<base>` element.
 *
 * @since 0.1.0
 * @category utils
 */
export const extractHtml = (
  html: string,
  url: string,
  options?: LoadOptions,
): Effect.Effect<RemoteDocument, JsonLdError.JsonLdError> =>
  Effect.suspend(() => {
    const htmlBase = Option.flatMap(Option.fromNullOr(/<base\s[^>]*>/i.exec(html)), (match) =>
      attribute(attributes(match[0]), 'href'),
    );
    const location = Option.match(htmlBase, {
      onNone: () => ({ documentUrl: url }),
      onSome: (href) => ({ documentUrl: Iri.resolve(href, url), htmlBase: href }),
    });
    const hash = url.indexOf('#');
    const fragment = hash === -1 ? '' : decodeURIComponent(url.slice(hash + 1));
    const scripts = Array.filter(scriptElements(html), (scriptElement) =>
      isJsonLdMediaType(mediaTypeOf(attribute(scriptElement.attrs, 'type'))),
    );
    const remote = (document: Result.Result<unknown, JsonLdError.JsonLdError>) =>
      Effect.fromResult(
        Result.map(document, (data): RemoteDocument => ({ ...location, document: data })),
      );
    if (fragment !== '') {
      const script = scripts.find((scriptElement) =>
        Option.exists(attribute(scriptElement.attrs, 'id'), (id) => id === fragment),
      );
      if (script === undefined) {
        return Effect.fail(loadingFailed(url, `no script element with id ${fragment}`));
      }
      return remote(parseScript(script.content));
    }
    if (options?.extractAllScripts === true) {
      return remote(
        Result.map(Result.all(scripts.map((script) => parseScript(script.content))), (values) =>
          values.flatMap((value) => (globalThis.Array.isArray(value) ? value : [value])),
        ),
      );
    }
    return Option.match(Array.head(scripts), {
      onNone: () => Effect.fail(loadingFailed(url, 'no JSON-LD script element')),
      onSome: (script) => remote(parseScript(script.content)),
    });
  });

/**
 * Builds a loader from a function fetching raw responses. Responses are
 * interpreted with `fromResponse`; alternate links are followed.
 *
 * @since 0.1.0
 * @category constructors
 */
export const fromFetch = (
  fetchResponse: (
    url: string,
    options?: LoadOptions,
  ) => Effect.Effect<Response, JsonLdError.JsonLdError>,
): Loader => {
  const load = (
    url: string,
    depth: number,
    options?: LoadOptions,
  ): Effect.Effect<RemoteDocument, JsonLdError.JsonLdError> =>
    fetchResponse(url, options).pipe(
      Effect.flatMap((response) => fromResponse(response, options)),
      Effect.flatMap((interpreted) => {
        if (Predicate.isTagged(interpreted, 'Document'))
          return Effect.succeed(interpreted.document);
        if (depth > 5) return Effect.fail(loadingFailed(url, 'too many alternate links'));
        return load(interpreted.url, depth + 1, options);
      }),
    );
  return {
    load: (url, options) =>
      load(url, 0, options).pipe(
        Effect.withSpan('DocumentLoader.load', { attributes: { 'url.full': url } }),
      ),
  };
};

/**
 * Wraps a loader with an in-memory cache of successfully loaded documents,
 * holding at most `capacity` (default 100) and evicting the least recently
 * used.
 *
 * @deprecated Use `makeCached`, which also shares one load between
 * concurrent requests for the same document and can expire entries.
 * @since 0.1.0
 * @category combinators
 */
export const cached = (loader: Loader, options?: { readonly capacity?: number }): Loader => {
  const capacity = Math.max(1, options?.capacity ?? 100);
  const cache = MutableHashMap.empty<string, RemoteDocument>();
  // Re-inserting moves a key to the end, so the first key is the least recently used.
  const remember = (key: string, doc: RemoteDocument) => {
    MutableHashMap.remove(cache, key);
    MutableHashMap.set(cache, key, doc);
    if (MutableHashMap.size(cache) > capacity) {
      Option.map(Iterable.head(MutableHashMap.keys(cache)), (oldest) =>
        MutableHashMap.remove(cache, oldest),
      );
    }
  };
  return {
    load: (url, loadOptions) =>
      Effect.suspend(() => {
        const key = `${loadOptions?.extractAllScripts === true ? '*' : ''}${url}`;
        return Option.match(MutableHashMap.get(cache, key), {
          onSome: (hit) => Effect.sync(() => (remember(key, hit), hit)),
          onNone: () =>
            Effect.tap(loader.load(url, loadOptions), (doc) =>
              Effect.sync(() => remember(key, doc)),
            ),
        });
      }),
  };
};

class CacheKey extends Data.Class<{
  readonly url: string;
  readonly profile: Option.Option<string>;
  readonly extractAllScripts: boolean;
}> {}

/**
 * Wraps a loader with an in-memory `Cache` of loaded documents: at most
 * `capacity` (default 100), least recently used first out, each kept for
 * `timeToLive` (default: until evicted). Concurrent loads of one document
 * share a single request, and a failed load is not kept.
 *
 * @since 0.7.0
 * @category combinators
 */
export const makeCached = (
  loader: Loader,
  options?: { readonly capacity?: number; readonly timeToLive?: Duration.Input },
): Effect.Effect<Loader> =>
  Effect.gen(function* () {
    const timeToLive = options?.timeToLive ?? Duration.infinity;
    const cache = yield* Cache.makeWith(
      (key: CacheKey) => {
        const loadOptions: Types.Mutable<LoadOptions> = {};
        if (Option.isSome(key.profile)) loadOptions.profile = key.profile.value;
        if (key.extractAllScripts) loadOptions.extractAllScripts = true;
        return loader.load(key.url, loadOptions);
      },
      {
        capacity: Math.max(1, options?.capacity ?? 100),
        timeToLive: (exit) => (Exit.isSuccess(exit) ? timeToLive : Duration.zero),
      },
    );

    return {
      load: (url, loadOptions) =>
        Cache.get(
          cache,
          new CacheKey({
            url,
            profile: Option.fromUndefinedOr(loadOptions?.profile),
            extractAllScripts: loadOptions?.extractAllScripts === true,
          }),
        ),
    } satisfies Loader;
  });

/**
 * A loader serving documents from a map of URL to document. Values may be
 * parsed JSON, JSON text, or complete `RemoteDocument`s. Unknown URLs fail
 * with `loading document failed`.
 *
 * @since 0.1.0
 * @category constructors
 */
export const makeStatic = (
  documents: Readonly<Record<string, unknown>> | ReadonlyMap<string, unknown>,
): Loader => {
  // A `Map` is read as one; any other value as a record of URL to document.
  const lookup = (key: string): Option.Option<unknown> => {
    if (isMap(documents))
      return documents.has(key) ? Option.some(documents.get(key)) : Option.none();
    return Object.hasOwn(documents, key) ? Option.some(documents[key]) : Option.none();
  };
  return {
    load: (url) =>
      Effect.suspend(() => {
        const found = lookup(Iri.withoutFragment(url));
        if (Option.isNone(found)) return Effect.fail(loadingFailed(url, 'not found'));
        const value = found.value;
        if (isRemoteDocument(value)) return Effect.succeed(value);
        if (Predicate.isString(value)) {
          return parseJson(value).pipe(
            Result.map((document) => ({
              documentUrl: url,
              document,
              contentType: 'application/ld+json',
            })),
            Result.mapError((error) => loadingFailed(url, `invalid JSON: ${String(error)}`)),
            Effect.fromResult,
          );
        }
        return Effect.succeed({
          documentUrl: url,
          document: value,
          contentType: 'application/ld+json',
        });
      }),
  };
};

const isMap = (
  documents: Readonly<Record<string, unknown>> | ReadonlyMap<string, unknown>,
): documents is ReadonlyMap<string, unknown> => documents instanceof Map;

const isRemoteDocument = (input: unknown): input is RemoteDocument =>
  Predicate.hasProperty(input, 'documentUrl') &&
  Predicate.hasProperty(input, 'document') &&
  Predicate.isString(input.documentUrl);

/**
 * A loader that fails for every URL (no remote loading).
 *
 * @since 0.1.0
 * @category constructors
 */
export const none: Loader = {
  load: (url) => Effect.fail(loadingFailed(url, 'remote documents are disabled')),
};

/**
 * Provides a static, in-memory `DocumentLoader`.
 *
 * @since 0.1.0
 * @category layers
 */
export const layerStatic = (
  documents: Readonly<Record<string, unknown>> | ReadonlyMap<string, unknown>,
): Layer.Layer<DocumentLoader> => Layer.succeed(DocumentLoader, makeStatic(documents));

/**
 * Provides a `DocumentLoader` from a loader implementation.
 *
 * @since 0.1.0
 * @category layers
 */
export const layer = (loader: Loader): Layer.Layer<DocumentLoader> =>
  Layer.succeed(DocumentLoader, loader);

const ACCEPT =
  'application/ld+json, application/json;q=0.9, text/html;q=0.8, application/xhtml+xml;q=0.8, */*;q=0.1';

/**
 * The request policy of the HTTP loader. Every field is optional; the
 * defaults suit a loader that processes untrusted JSON-LD.
 *
 * @since 0.6.0
 * @category models
 */
export interface HttpOptions {
  /**
   * Allow loopback, private, link-local and other non-public addresses
   * (default `false`). Only the URL's host is checked, not what a name
   * resolves to or where a redirect leads, so this is no substitute for
   * network egress rules.
   */
  readonly allowPrivateHosts?: boolean;
  /** Time limit for one request, body included (default 10 seconds). */
  readonly timeout?: Duration.Input;
  /** The largest body accepted, in bytes (default 1 MiB). */
  readonly maxBytes?: number;
  /** How many documents the cache holds (default 100). */
  readonly cacheSize?: number;
  /** How long a cached document is kept (default: until evicted). */
  readonly cacheTimeToLive?: Duration.Input;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

const isPrivateIpv4 = (host: string): boolean => {
  const match = IPV4.exec(host);
  if (match === null) return false;
  const firstNumberValue = Number(match[1]);
  const secondNumberValue = Number(match[2]);
  return (
    firstNumberValue === 0 ||
    firstNumberValue === 10 ||
    firstNumberValue === 127 ||
    (firstNumberValue === 100 && secondNumberValue >= 64 && secondNumberValue <= 127) ||
    (firstNumberValue === 169 && secondNumberValue === 254) ||
    (firstNumberValue === 172 && secondNumberValue >= 16 && secondNumberValue <= 31) ||
    (firstNumberValue === 192 && secondNumberValue === 168) ||
    (firstNumberValue === 198 && (secondNumberValue === 18 || secondNumberValue === 19)) ||
    firstNumberValue >= 224
  );
};

const isPrivateIpv6 = (host: string): boolean => {
  const lowerCase = host.toLowerCase();
  if (lowerCase === '::' || lowerCase === '::1') return true;
  if (/^f[cd]/.test(lowerCase) || /^fe[89ab]/.test(lowerCase)) return true;
  // IPv4-mapped (`::ffff:a.b.c.d`; the URL parser writes it in hex)
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lowerCase);
  if (mapped !== null) {
    const hi = Number.parseInt(mapped[1] ?? '0', 16);
    const lo = Number.parseInt(mapped[2] ?? '0', 16);
    return isPrivateIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return false;
};

/**
 * Why the HTTP loader refuses a URL, or `None` when it may fetch it: the
 * scheme must be `http` or `https`, and unless `allowPrivateHosts` the host
 * must not be `localhost` or a loopback, private, link-local, shared or
 * reserved address.
 *
 * @since 0.6.0
 * @category utils
 */
export const refusal = (url: string, options?: HttpOptions): Option.Option<string> => {
  if (!URL.canParse(url)) return Option.some('not a URL');
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return Option.some(`scheme ${parsed.protocol} is not allowed`);
  }
  if (options?.allowPrivateHosts === true) return Option.none();
  const host = parsed.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return Option.some('loopback host');
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) return Option.some('non-public address');
  return Option.none();
};

const tooLarge = (url: string, maxBytes: number) =>
  loadingFailed(url, `the document is larger than ${maxBytes} bytes`);

/**
 * Builds a loader on top of an `HttpClient`, with a request policy: see
 * `HttpOptions` for what it refuses and bounds.
 *
 * @since 0.6.0
 * @category constructors
 */
export const makeHttpWith = (
  policy?: HttpOptions,
): Effect.Effect<Loader, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const maxBytes = policy?.maxBytes ?? 1024 * 1024;
    const timeout = policy?.timeout ?? '10 seconds';
    const readBody = (url: string, response: HttpClientResponse.HttpClientResponse) => {
      const declared = Number(
        Option.getOrElse(Headers.get(response.headers, 'content-length'), () => '0'),
      );
      if (declared > maxBytes) return Effect.fail(tooLarge(url, maxBytes));
      return response.stream.pipe(
        Stream.mapError((error) => loadingFailed(url, String(error))),
        Stream.runFoldEffect(
          (): { size: number; chunks: Array<Uint8Array> } => ({ size: 0, chunks: [] }),
          (acc, chunk) => {
            const size = acc.size + chunk.length;
            if (size > maxBytes) return Effect.fail(tooLarge(url, maxBytes));
            acc.chunks.push(chunk);
            return Effect.succeed({ size, chunks: acc.chunks });
          },
        ),
        Effect.map(({ size, chunks }) => {
          const bytes = new Uint8Array(size);
          Array.reduce(
            chunks,
            0,
            (offset, chunk) => (bytes.set(chunk, offset), offset + chunk.length),
          );
          return new TextDecoder().decode(bytes);
        }),
      );
    };
    const fetchResponse = (url: string, options?: LoadOptions) =>
      Effect.gen(function* () {
        const refused = refusal(url, policy);
        if (Option.isSome(refused)) return yield* loadingFailed(url, refused.value);
        const accept =
          options?.profile !== undefined
            ? `application/ld+json;profile="${options.profile}", ${ACCEPT}`
            : ACCEPT;
        const request = HttpClientRequest.get(Iri.withoutFragment(url)).pipe(
          HttpClientRequest.setHeader('accept', accept),
        );
        const response = yield* client
          .execute(request)
          .pipe(Effect.mapError((error) => loadingFailed(url, String(error))));
        const body = yield* readBody(url, response);

        const finalUrl = response.url === '' ? url : response.url;
        const hash = url.indexOf('#');
        const out: Types.Mutable<Response> = {
          url: hash === -1 ? finalUrl : finalUrl + url.slice(hash),
          status: response.status,
          body,
        };
        const contentType = Headers.get(response.headers, 'content-type');
        if (Option.isSome(contentType)) out.contentType = contentType.value;
        const link = Headers.get(response.headers, 'link');
        if (Option.isSome(link)) out.link = link.value;
        return out;
      }).pipe(
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () => Effect.fail(loadingFailed(url, 'timed out')),
        }),
      );
    return yield* makeCached(fromFetch(fetchResponse), {
      capacity: policy?.cacheSize ?? 100,
      ...(policy?.cacheTimeToLive !== undefined && { timeToLive: policy.cacheTimeToLive }),
    });
  });

/**
 * Builds a loader on top of an `HttpClient` with the default `HttpOptions`:
 * `http` / `https` only, no private hosts, 10 second timeout, 1 MiB bodies,
 * 100 cached documents.
 *
 * @since 0.1.0
 * @category constructors
 */
export const makeHttp: Effect.Effect<Loader, never, HttpClient.HttpClient> = makeHttpWith();

/**
 * A caching `DocumentLoader` backed by the Effect `HttpClient`, with the
 * default `HttpOptions`.
 *
 * @since 0.1.0
 * @category layers
 */
export const layerHttp: Layer.Layer<DocumentLoader, never, HttpClient.HttpClient> = Layer.effect(
  DocumentLoader,
  makeHttp,
);

/**
 * A caching `DocumentLoader` backed by the Effect `HttpClient`, with a request
 * policy.
 *
 * @since 0.6.0
 * @category layers
 */
export const layerHttpWith = (
  policy?: HttpOptions,
): Layer.Layer<DocumentLoader, never, HttpClient.HttpClient> =>
  Layer.effect(DocumentLoader, makeHttpWith(policy));

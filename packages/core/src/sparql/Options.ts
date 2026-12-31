/**
 * Server configuration.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Duration from 'effect/Duration';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import type * as HttpServerRequest from 'effect/http/HttpServerRequest';

/**
 * CORS settings.
 *
 * @since 0.1.0
 * @category models
 */
export interface CorsOptions {
  /** Allowed origins (default: any, `*`). */
  readonly allowedOrigins?: ReadonlyArray<string>;
  /** Allowed request headers (default: whatever the preflight asks for). */
  readonly allowedHeaders?: ReadonlyArray<string>;
  /** Response headers exposed to scripts. */
  readonly exposedHeaders?: ReadonlyArray<string>;
  /** Preflight cache duration in seconds. */
  readonly maxAge?: number;
  /** Whether to allow credentials. */
  readonly credentials?: boolean;
}

/**
 * Server options. Every field is optional.
 *
 * @since 0.1.0
 * @category models
 */
export interface Options {
  /** Path of the SPARQL query endpoint (default `/sparql`). */
  readonly path?: `/${string}`;
  /**
   * Path of the SPARQL update endpoint (default: the query endpoint, which
   * then accepts both).
   */
  readonly updatePath?: `/${string}`;
  /**
   * Path of the Graph Store Protocol endpoint (default `/rdf-graph-store`),
   * or `false` to disable it. Graphs are identified indirectly with
   * `?default` / `?graph=<iri>` on this path, or directly by any URL below it.
   */
  readonly graphStorePath?: `/${string}` | false;
  /**
   * The public origin of the server (e.g. `https://data.example.org`), used to
   * build the request URLs that serve as base IRIs and as directly
   * identified graph IRIs. Defaults to the request's `Host` header (and
   * `X-Forwarded-Proto`).
   */
  readonly baseUrl?: string;
  /**
   * The base IRI for queries and updates. Defaults to the endpoint URL, as
   * suggested by the protocol.
   */
  readonly baseIri?: string;
  /** Rejects updates and Graph Store writes (default `false`). */
  readonly readOnly?: boolean;
  /**
   * Time limit for evaluating a query. A query that produces no result in
   * time is answered with `503 Service Unavailable`; a streaming response
   * that exceeds it is aborted.
   */
  readonly queryTimeout?: Duration.Input;
  /** Time limit for an update request (`503` when exceeded). */
  readonly updateTimeout?: Duration.Input;
  /** The maximum number of solutions or triples returned by a query. */
  readonly maxResults?: number;
  /** Enables CORS (`true` for permissive defaults). */
  readonly cors?: boolean | CorsOptions;
  /** Logs every request with Effect logging (default `false` for the handler). */
  readonly logging?: boolean;
  /** Serve a service description on `GET` without a query (default `true`). */
  readonly serviceDescription?: boolean;
  /** Advertised in the service description: `sd:UnionDefaultGraph`. */
  readonly unionDefaultGraph?: boolean;
  /** Advertised in the service description: `sd:BasicFederatedQuery`. */
  readonly federation?: boolean;
  /** Prefixes used when serialising graphs in syntaxes that support them. */
  readonly prefixes?: Readonly<Record<string, string>>;
  /**
   * Gzip query results and graphs, streamed, for clients that send
   * `Accept-Encoding: gzip` (default `false`; leave it off behind a proxy
   * that compresses). Uses the platform's `CompressionStream`.
   *
   * @since 0.6.0
   */
  readonly compress?: boolean;
}

/**
 * Options with defaults applied.
 *
 * @since 0.1.0
 * @category models
 */
export interface Resolved {
  readonly path: `/${string}`;
  readonly updatePath: `/${string}`;
  readonly graphStorePath: Option.Option<`/${string}`>;
  readonly baseUrl: Option.Option<string>;
  readonly baseIri: Option.Option<string>;
  readonly readOnly: boolean;
  readonly queryTimeout: Option.Option<Duration.Duration>;
  readonly updateTimeout: Option.Option<Duration.Duration>;
  readonly maxResults: Option.Option<number>;
  readonly cors: Option.Option<CorsOptions>;
  readonly logging: boolean;
  readonly serviceDescription: boolean;
  readonly unionDefaultGraph: boolean;
  readonly federation: boolean;
  readonly prefixes: Readonly<Record<string, string>>;
  readonly compress: boolean;
}

/** Removes a trailing slash (but not the root's): the path still starts with `/`. */
const trimSlash = (path: `/${string}`): `/${string}` =>
  path.length > 1 && path.endsWith('/') ? `/${path.slice(1, -1)}` : path;

const duration = (input?: Duration.Input): Option.Option<Duration.Duration> =>
  Option.map(Option.fromUndefinedOr(input), Duration.fromInputUnsafe);

/**
 * Applies the defaults.
 *
 * @since 0.1.0
 * @category constructors
 */
export const resolve = (options: Options = {}): Resolved => {
  const path = trimSlash(options.path ?? '/sparql');
  return {
    path,
    updatePath: trimSlash(options.updatePath ?? path),
    graphStorePath:
      options.graphStorePath === false
        ? Option.none()
        : Option.some(trimSlash(options.graphStorePath ?? '/rdf-graph-store')),
    baseUrl: Option.fromUndefinedOr(options.baseUrl),
    baseIri: Option.fromUndefinedOr(options.baseIri),
    readOnly: options.readOnly ?? false,
    queryTimeout: duration(options.queryTimeout),
    updateTimeout: duration(options.updateTimeout),
    maxResults: Option.fromUndefinedOr(options.maxResults),
    cors:
      options.cors === true
        ? Option.some({})
        : options.cors === false
          ? Option.none()
          : Option.fromUndefinedOr(options.cors),
    logging: options.logging ?? false,
    serviceDescription: options.serviceDescription ?? true,
    unionDefaultGraph: options.unionDefaultGraph ?? false,
    federation: options.federation ?? false,
    prefixes: options.prefixes ?? {},
    compress: options.compress ?? false,
  };
};

const stripTrailing = (path: string): string =>
  path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;

/**
 * The absolute URL of a request (without fragment), using `baseUrl`, the
 * request's absolute URL, or its `Host` header.
 *
 * @since 0.1.0
 * @category utils
 */
export const requestUrl = (
  request: HttpServerRequest.HttpServerRequest,
  options: Resolved,
): URL => {
  const raw = request.originalUrl;
  const parsed = new URL(raw, 'http://localhost');
  if (Option.isSome(options.baseUrl)) {
    return new URL(parsed.pathname + parsed.search, options.baseUrl.value);
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return parsed;
  const host = request.headers['host'] ?? 'localhost';
  const proto = ((request.headers['x-forwarded-proto'] ?? 'http').split(',', 1)[0] ?? '').trim();
  return new URL(parsed.pathname + parsed.search, `${proto}://${host}`);
};

/**
 * Whether a write (an update or a Graph Store write) comes from a page on
 * another origin that CORS does not admit: the browser says so
 * (`Sec-Fetch-Site: cross-site`), or the `Origin` is neither the server's own
 * nor one of `cors.allowedOrigins`. Such a request is how a form on any web
 * page could change the store (CSRF), so the server refuses it. A request
 * with neither header (curl, server-to-server) is not cross-origin, and
 * permissive CORS (`cors: true`) admits every origin.
 *
 * @since 0.6.0
 * @category utils
 */
export const isCrossOriginWrite = (
  request: HttpServerRequest.HttpServerRequest,
  options: Resolved,
): boolean => {
  if (Option.isSome(options.cors)) {
    const listed = options.cors.value.allowedOrigins;
    if (listed === undefined || Array.isReadonlyArrayEmpty(listed)) return false;
  }
  const allowed = Option.getOrUndefined(options.cors)?.allowedOrigins;
  const origin = request.headers['origin'];
  if (origin !== undefined && allowed?.includes(origin) === true) return false;
  if (request.headers['sec-fetch-site'] === 'cross-site') return true;
  if (origin === undefined) return false;
  return origin !== requestUrl(request, options).origin;
};

/**
 * The path of a request URL, without query string and trailing slash.
 *
 * @since 0.1.0
 * @category utils
 */
export const requestPath = (url: string): string => {
  const pathname = new URL(url, 'http://localhost').pathname;
  // A malformed percent-encoding is matched as written.
  return stripTrailing(
    Result.getOrElse(
      Result.try(() => decodeURI(pathname)),
      () => pathname,
    ),
  );
};

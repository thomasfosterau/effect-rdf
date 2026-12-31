/**
 * The errors of the SPARQL client. Every operation fails with a
 * `SparqlClientError`, one of:
 *
 * - `HttpStatusError`: the server answered with a non-success status (the
 *   response body is kept, e.g. a syntax error message);
 * - `MalformedResponseError`: the response could not be parsed;
 * - `UnsupportedMediaTypeError`: the response has a media type the client
 *   cannot read;
 * - `TransportError`: the request could not be sent or the response not
 *   received;
 * - `TimeoutError`: the request exceeded the configured timeout;
 * - `ConfigurationError`: the operation needs an endpoint that is not
 *   configured;
 * - `GenerateError`: a query or update given as an AST holds a term that
 *   cannot be written as SPARQL (see `Generator`).
 *
 * @since 0.1.0
 */
import * as HashSet from 'effect/HashSet';
import * as Match from 'effect/Match';
import * as Predicate from 'effect/Predicate';
import * as Schema from 'effect/Schema';
import type { GenerateError } from './Generator.ts';

/**
 * The server answered with a non-success HTTP status.
 *
 * @since 0.1.0
 * @category errors
 */
export class HttpStatusError extends Schema.TaggedError<
  HttpStatusError,
  { readonly brand: unique symbol }
>()('HttpStatusError', {
  method: Schema.String,
  url: Schema.String,
  status: Schema.Int,
  /** The response body (truncated to 64 KiB). */
  body: Schema.String,
}) {
  override get message(): string {
    const body = this.body.trim();
    return `${this.method} ${this.url} failed with status ${this.status}${body === '' ? '' : `: ${body.slice(0, 500)}`}`;
  }
}

/**
 * The response could not be parsed.
 *
 * @since 0.1.0
 * @category errors
 */
export class MalformedResponseError extends Schema.TaggedError<
  MalformedResponseError,
  { readonly brand: unique symbol }
>()('MalformedResponseError', {
  message: Schema.String,
  contentType: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}

/**
 * The response has a media type the client cannot read.
 *
 * @since 0.1.0
 * @category errors
 */
export class UnsupportedMediaTypeError extends Schema.TaggedError<
  UnsupportedMediaTypeError,
  { readonly brand: unique symbol }
>()('UnsupportedMediaTypeError', {
  contentType: Schema.String,
  expected: Schema.Array(Schema.String),
}) {
  override get message(): string {
    return `Unsupported response media type '${this.contentType}' (expected one of ${this.expected.join(', ')})`;
  }
}

/**
 * The request could not be sent or the response not received.
 *
 * @since 0.1.0
 * @category errors
 */
export class TransportError extends Schema.TaggedError<
  TransportError,
  { readonly brand: unique symbol }
>()('TransportError', {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/**
 * The request exceeded the configured timeout.
 *
 * @since 0.1.0
 * @category errors
 */
export class TimeoutError extends Schema.TaggedError<
  TimeoutError,
  { readonly brand: unique symbol }
>()('TimeoutError', {
  message: Schema.String,
}) {}

/**
 * The operation needs an endpoint that is not configured (e.g. a Graph
 * Store operation without `graphStoreEndpoint`).
 *
 * @since 0.1.0
 * @category errors
 */
export class ConfigurationError extends Schema.TaggedError<
  ConfigurationError,
  { readonly brand: unique symbol }
>()('ConfigurationError', {
  message: Schema.String,
}) {}

/**
 * Any error of the SPARQL client.
 *
 * @since 0.1.0
 * @category errors
 */
export type SparqlClientError =
  | HttpStatusError
  | MalformedResponseError
  | UnsupportedMediaTypeError
  | TransportError
  | TimeoutError
  | ConfigurationError
  | GenerateError;

const TAGS = HashSet.make(
  'HttpStatusError',
  'MalformedResponseError',
  'UnsupportedMediaTypeError',
  'TransportError',
  'TimeoutError',
  'ConfigurationError',
  'GenerateError',
);

/**
 * Whether a value is a `SparqlClientError`.
 *
 * @since 0.1.0
 * @category guards
 */
export const isSparqlClientError = (input: unknown): input is SparqlClientError =>
  Predicate.isTagged(input, 'HttpStatusError') ||
  (Predicate.hasProperty(input, '_tag') &&
    Predicate.isString(input._tag) &&
    HashSet.has(TAGS, input._tag));

/**
 * Whether an error is worth retrying: transport failures, timeouts, and the
 * statuses `408`, `429`, `502`, `503` and `504`.
 *
 * @since 0.1.0
 * @category guards
 */
export const isTransient = (error: SparqlClientError): boolean => {
  return Match.value(error).pipe(
    Match.tag('TransportError', 'TimeoutError', () => true),
    Match.tag('HttpStatusError', (http) => [408, 429, 502, 503, 504].includes(http.status)),
    Match.orElse(() => false),
  );
};

/**
 * Streamed gzip for server responses, negotiated on `Accept-Encoding`.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Stream from 'effect/Stream';
import * as String from 'effect/String';
import * as Headers from 'effect/http/Headers';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';

/** Whether an `Accept-Encoding` header admits gzip (RFC 9110 §12.5.3). */
export const acceptsGzip = (header?: string): boolean => {
  if (header === undefined) return false;
  const weights = Array.map(header.split(','), (part) => {
    const [coding = '', ...params] = part.split(';').map(String.trim);
    const quotient = Array.findFirst(params, (param) => /^q=/i.test(param)).pipe(
      Option.map((path) => Number(path.slice(2))),
      Option.getOrElse(() => 1),
    );
    return [coding.toLowerCase(), quotient] as const;
  });
  const weight = (coding: string) =>
    Array.findFirst(weights, ([character]) => character === coding).pipe(
      Option.map(([, quotient]) => quotient),
    );
  const gzip = Option.orElse(weight('gzip'), () => weight('x-gzip'));
  return Option.getOrElse(gzip, () => Option.getOrElse(weight('*'), () => 0)) > 0;
};

// `BufferSource` excludes a view over a `SharedArrayBuffer`: copy only those.
const bufferSource = (chunk: Uint8Array): BufferSource => {
  const buffer = chunk.buffer;
  return buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer, chunk.byteOffset, chunk.byteLength)
    : chunk.slice();
};

const gzip = (body: Stream.Stream<Uint8Array, unknown>): Stream.Stream<Uint8Array, unknown> =>
  Stream.fromReadableStream({
    evaluate: () =>
      Stream.toReadableStream(Stream.map(body, bufferSource)).pipeThrough(
        new CompressionStream('gzip'),
      ),
    onError: (error) => error,
  });

const appendVary = (response: HttpServerResponse.HttpServerResponse) => {
  const vary = response.headers['vary'];
  return HttpServerResponse.setHeader(
    response,
    'vary',
    vary === undefined ? 'Accept-Encoding' : `${vary}, Accept-Encoding`,
  );
};

/**
 * Gzips a streamed or byte body when the client accepts it. Other bodies,
 * and responses that already carry a `Content-Encoding`, pass through.
 */
export const compress = (
  response: HttpServerResponse.HttpServerResponse,
  acceptEncoding?: string,
): HttpServerResponse.HttpServerResponse => {
  const body = response.body;
  if (response.headers['content-encoding'] !== undefined) return response;
  const streamed = Predicate.isTagged(body, 'Stream');
  if (!streamed && !Predicate.isTagged(body, 'Uint8Array')) return response;
  const varied = appendVary(response);
  if (!acceptsGzip(acceptEncoding)) return varied;
  const bytes = streamed ? body.stream : Stream.succeed(body.body);
  return HttpServerResponse.setHeader(
    HttpServerResponse.stream(gzip(bytes), {
      status: varied.status,
      // The length of the body before compression.
      headers: Headers.remove(varied.headers, 'content-length'),
      contentType: body.contentType,
    }),
    'content-encoding',
    'gzip',
  );
};

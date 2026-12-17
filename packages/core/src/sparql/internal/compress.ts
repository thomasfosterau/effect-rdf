/**
 * Streamed gzip for server responses, negotiated on `Accept-Encoding`.
 *
 * @internal
 */
import * as Arr from 'effect/Array';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Stream from 'effect/Stream';
import * as Str from 'effect/String';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';

/** Whether an `Accept-Encoding` header admits gzip (RFC 9110 §12.5.3). */
export const acceptsGzip = (header: string | undefined): boolean => {
  if (header === undefined) return false;
  const weights = Arr.map(header.split(','), (part) => {
    const [coding = '', ...params] = part.split(';').map(Str.trim);
    const q = Arr.findFirst(params, (p) => /^q=/i.test(p)).pipe(
      Option.map((p) => Number(p.slice(2))),
      Option.getOrElse(() => 1),
    );
    return [coding.toLowerCase(), q] as const;
  });
  const weight = (coding: string) =>
    Arr.findFirst(weights, ([c]) => c === coding).pipe(Option.map(([, q]) => q));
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
  acceptEncoding: string | undefined,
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
      headers: varied.headers,
      contentType: body.contentType,
    }),
    'content-encoding',
    'gzip',
  );
};

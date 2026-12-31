import * as Array from 'effect/Array';
import * as Stream from 'effect/Stream';

/**
 * The bytes of a text body, one buffer per chunk of the stream: serialisers
 * emit a string per row or statement, and encoding (or gzipping) each on its
 * own costs more than producing it.
 *
 * @internal
 */
export const encodeBody = <E>(body: Stream.Stream<string, E>): Stream.Stream<Uint8Array, E> =>
  Stream.encodeText(Stream.mapArray(body, (chunk) => Array.of(chunk.join(''))));

/**
 * The package's only native `JSON.parse` and `JSON.stringify`. Parsing stays
 * native because the engine's `SyntaxError` text is part of the parsers'
 * error messages, and `Schema.fromJsonString` reports only "Expected a valid
 * JSON string". Writing skips Schema's encoder, which costs about 7x
 * `JSON.stringify` per SPARQL result row.
 *
 * @internal
 */
import * as Result from 'effect/Result';
import type * as Schema from 'effect/Schema';
import type * as TermJson from '../TermJson.ts';

/**
 * Parses JSON text, failing with the engine's `SyntaxError`.
 *
 * @internal
 */
export const parse = (text: string): Result.Result<Schema.Json, SyntaxError> =>
  Result.try({
    try: (): Schema.Json => JSON.parse(text),
    catch: (entry) => (entry instanceof SyntaxError ? entry : new SyntaxError(String(entry))),
  });

/**
 * The JSON text of a SPARQL results header's variables or of one results row.
 *
 * @internal
 */
export const stringify = (
  value: ReadonlyArray<string> | Readonly<Record<string, TermJson.GroundTerm>>,
): string => JSON.stringify(value);

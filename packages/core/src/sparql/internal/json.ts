/**
 * Native JSON text. Parsing keeps the engine's `SyntaxError` text, which the
 * results parsers put in their error messages (`Schema.fromJsonString`
 * reports only "Expected a valid JSON string"). Writing skips Schema's
 * encoder, which costs about 7x `JSON.stringify` per result row.
 *
 * @internal
 */
import * as Result from 'effect/Result';
import type * as TermJson from '../../TermJson.ts';

/** Parses JSON text; the failure is the engine's `SyntaxError`, as text. */
export const parse = (text: string): Result.Result<unknown, string> =>
  Result.try({ try: () => JSON.parse(text), catch: (cause) => String(cause) });

/** The JSON text of a results header's variables or of one results row. */
export const stringify = (
  value: ReadonlyArray<string> | Readonly<Record<string, TermJson.GroundTerm>>,
): string => JSON.stringify(value);

/**
 * The XML syntax of RIF Core.
 *
 * @since 0.9.0
 */
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import { RdfParseError } from '../Serialization.ts';
import type { Document, Formula } from './Document.ts';
import { type Failure, readDocument, readFormula } from './internal/reader.ts';

/**
 * @since 0.9.0
 * @category models
 */
export interface Options {
  /** What relative IRIs are resolved against. Without it they are an error. */
  readonly baseIri?: string;
}

const parsed = <A>(result: () => Result.Result<A, Failure>): Effect.Effect<A, RdfParseError> =>
  Effect.suspend(() =>
    Effect.fromResult(
      Result.mapError(
        result(),
        ({ message, position }) =>
          new RdfParseError({
            format: 'rif',
            message,
            line: position.line,
            column: position.column,
          }),
      ),
    ),
  );

/**
 * Reads a RIF Core document. It fails on what only the larger dialects have
 * (equality in a conclusion, subclass formulas, uninterpreted functions, lists
 * with variables), on a variable that is not declared and on a constant that
 * is not in the lexical space of its datatype.
 *
 * Whether the rules are safe, and the built-ins known, is checked when a
 * reasoner is made.
 *
 * @example
 * ```ts
 * import { RifXml } from '@thomasfosterau/effect-rdf/rif'
 *
 * const document = RifXml.parse(`
 *   <Document xmlns="http://www.w3.org/2007/rif#">
 *     <payload><Group/></payload>
 *   </Document>`)
 * ```
 *
 * @since 0.9.0
 * @category parsing
 */
export const parse = (
  input: string,
  options: Options = {},
): Effect.Effect<Document, RdfParseError> =>
  parsed(() => readDocument(input, Option.fromUndefinedOr(options.baseIri)));

/**
 * Reads a condition on its own, to ask a reasoner about.
 *
 * @since 0.9.0
 * @category parsing
 */
export const parseFormula = (
  input: string,
  options: Options = {},
): Effect.Effect<Formula, RdfParseError> =>
  parsed(() => readFormula(input, Option.fromUndefinedOr(options.baseIri)));

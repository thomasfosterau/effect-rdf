/**
 * [RDF Dataset Canonicalization](https://www.w3.org/TR/rdf-canon/)
 * (RDFC-1.0): labels the blank nodes of a dataset deterministically, so that
 * isomorphic datasets have the same canonical N-Quads document, which can
 * then be hashed, signed or compared as text.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { Canonicalization } from '@thomasfosterau/effect-rdf/canonicalization'
 * import { Turtle } from '@thomasfosterau/effect-rdf/turtle'
 *
 * const program = Effect.gen(function* () {
 *   const { dataset } = yield* Turtle.parse('[] <urn:knows> [ <urn:name> "Bob" ] .')
 *   const { nquads } = yield* Canonicalization.canonicalize(dataset)
 *   return nquads
 * })
 * ```
 *
 * @since 0.9.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as Dataset from '../Dataset.ts';
import * as NQuads from '../ntriples/NQuads.ts';
import type * as Serialization from '../Serialization.ts';
import * as Term from '../Term.ts';
import * as Hash from '../internal/hash.ts';
import { compareCodePoints } from './internal/codePoints.ts';
import * as rdfc10 from './internal/rdfc10.ts';

/**
 * Why a dataset could not be canonicalised:
 *
 * - `WorkLimit`: it needs more work than `maxWork` allows.
 * - `UnsupportedTerm`: it has a blank node inside a triple term, which
 *   RDFC-1.0 (an RDF 1.1 algorithm) does not define.
 *
 * @since 0.9.0
 * @category errors
 */
export class CanonicalizationError extends Schema.TaggedError<
  CanonicalizationError,
  { readonly brand: unique symbol }
>()('CanonicalizationError', {
  reason: Schema.Literals(['WorkLimit', 'UnsupportedTerm']),
  message: Schema.String,
}) {}

/**
 * The hash function RDFC-1.0 is run with. Datasets canonicalised with
 * different functions may be labelled differently.
 *
 * @since 0.9.0
 * @category models
 */
export type HashAlgorithm = 'SHA-256' | 'SHA-384';

/**
 * Options for `canonicalize`.
 *
 * @since 0.9.0
 * @category models
 */
export interface CanonicalizeOptions {
  /** Defaults to `SHA-256`, as the specification does. */
  readonly hashAlgorithm?: HashAlgorithm;
  /**
   * The most work to spend telling apart blank nodes whose own quads look the
   * same, in quads visited and candidate orderings tried, before failing with
   * a `WorkLimit` error. The cost can grow factorially, so a small hostile
   * dataset could otherwise run for ever. Defaults to `defaultMaxWork` of the
   * dataset.
   */
  readonly maxWork?: number;
}

/**
 * A canonicalised dataset.
 *
 * @since 0.9.0
 * @category models
 */
export interface CanonicalDataset {
  /** The dataset with its blank nodes labelled `c14n0`, `c14n1`, … */
  readonly dataset: Dataset.Dataset;
  /** The canonical N-Quads document: one line per quad, in code point order. */
  readonly nquads: string;
  /** The canonical label of each blank node, by its label in the input. */
  readonly labels: HashMap.HashMap<string, string>;
}

/**
 * The default `maxWork` for a dataset: 500,000, plus 50 for each quad.
 *
 * @since 0.9.0
 * @category canonicalization
 */
export const defaultMaxWork = (dataset: Dataset.Dataset): number => 500_000 + 50 * dataset.size;

const hashFunction = (algorithm: HashAlgorithm): ((input: string) => string) =>
  algorithm === 'SHA-384' ? Hash.sha384 : Hash.sha256;

const hasNestedBlankNode = (quad: Term.Quad): boolean =>
  [quad.subject, quad.object].some((term) => Term.isTriple(term) && Term.hasBlankNodes(term));

/** `quad` with its blank nodes relabelled. */
const relabel = (quad: Term.Quad, labels: HashMap.HashMap<string, string>): Term.Quad =>
  Term.mapTerms(quad, (term) =>
    Term.isBlankNode(term)
      ? Option.match(HashMap.get(labels, term.value), {
          onNone: () => term,
          onSome: Term.blankNode,
        })
      : term,
  );

/** The lines of an N-Quads document in code point order. */
const sortLines = (document: string): string =>
  Array.sort(document.split('\n').slice(0, -1), compareCodePoints)
    .map((line) => `${line}\n`)
    .join('');

/**
 * Canonicalises a dataset with RDFC-1.0. Two datasets have the same `nquads`
 * exactly when they are isomorphic.
 *
 * Triple terms and base directions, which RDFC-1.0 predates, are written as
 * RDF 1.2 canonical N-Quads writes them; a triple term that holds a blank
 * node fails.
 *
 * @since 0.9.0
 * @category canonicalization
 */
export const canonicalize = (
  dataset: Dataset.Dataset,
  options?: CanonicalizeOptions,
): Effect.Effect<CanonicalDataset, CanonicalizationError | Serialization.RdfSerializeError> =>
  Effect.gen(function* () {
    const quads = Dataset.toArray(dataset);
    const nested = quads.find(hasNestedBlankNode);
    if (nested !== undefined) {
      return yield* new CanonicalizationError({
        reason: 'UnsupportedTerm',
        message: `RDFC-1.0 does not define blank nodes inside triple terms: ${nested.key}`,
      });
    }
    const maxWork = options?.maxWork ?? defaultMaxWork(dataset);
    const labels = yield* rdfc10
      .label(quads, hashFunction(options?.hashAlgorithm ?? 'SHA-256'), maxWork)
      .pipe(
        Effect.mapError(
          () =>
            new CanonicalizationError({
              reason: 'WorkLimit',
              message: `Canonicalising the dataset takes more than ${maxWork} units of work`,
            }),
        ),
      );
    const canonical = Dataset.map(dataset, (quad) => relabel(quad, labels));
    const document = yield* NQuads.serialize(canonical);

    return { dataset: canonical, nquads: sortLines(document), labels };
  }).pipe(
    Effect.withSpan('Canonicalization.canonicalize', {
      attributes: { 'rdf.dataset.size': dataset.size },
    }),
  );

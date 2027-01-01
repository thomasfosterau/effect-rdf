/**
 * Where the documents and graphs that RIF documents import come from. Nothing
 * here reaches the network: what an IRI stands for is for the app to say.
 *
 * @since 0.9.0
 */
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Record from 'effect/Record';
import * as Schema from 'effect/Schema';
import type * as Dataset from '../Dataset.ts';
import type { Document } from './Document.ts';

/**
 * An imported document or graph that could not be read.
 *
 * @since 0.9.0
 * @category errors
 */
export class RifLoadError extends Schema.TaggedError<
  RifLoadError,
  { readonly brand: unique symbol }
>()('RifLoadError', {
  message: Schema.String,
  iri: Schema.String,
}) {}

/**
 * Reads what a document imports: other documents, and RDF graphs.
 *
 * @since 0.9.0
 * @category services
 */
export class Loader extends Context.Service<
  Loader,
  {
    readonly document: (iri: string) => Effect.Effect<Document, RifLoadError>;
    /** Every graph of the dataset is read as one. */
    readonly graph: (iri: string) => Effect.Effect<Dataset.Dataset, RifLoadError>;
  }
>()('@thomasfosterau/effect-rdf/rif/Loader') {}

/**
 * What a `Loader` in memory holds, by IRI.
 *
 * @since 0.9.0
 * @category models
 */
export interface Sources {
  readonly documents?: Readonly<Record<string, Document>>;
  readonly graphs?: Readonly<Record<string, Dataset.Dataset>>;
}

const find = <A>(
  sources: Readonly<Record<string, A>>,
  iri: string,
): Effect.Effect<A, RifLoadError> =>
  Effect.fromOption(Record.get(sources, iri)).pipe(
    Effect.mapError(() => new RifLoadError({ message: `Nothing to load at <${iri}>`, iri })),
  );

/**
 * A `Loader` of documents and graphs that are already in memory. Anything else
 * is an error, so without sources it lets nothing be imported.
 *
 * @since 0.9.0
 * @category constructors
 */
export const make = (sources: Sources = {}): Loader['Service'] =>
  Loader.of({
    document: (iri) => find(sources.documents ?? {}, iri),
    graph: (iri) => find(sources.graphs ?? {}, iri),
  });

/**
 * `make` as a layer.
 *
 * @since 0.9.0
 * @category layers
 */
export const layer = (sources: Sources = {}): Layer.Layer<Loader> =>
  Layer.succeed(Loader, make(sources));

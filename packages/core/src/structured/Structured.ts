/**
 * Structured data embedded in HTML pages: RDFa, microdata and JSON-LD
 * `<script>` blocks, read from one parse of the page and merged into one dataset, as
 * structured-data extractors do.
 *
 * @since 0.7.0
 */
import * as Html from '@thomasfosterau/effect-xml/Html';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Dataset from '../Dataset.ts';
import * as Serialization from '../Serialization.ts';
import * as Term from '../Term.ts';
import { parse as parseJson } from '../internal/json.ts';
import type * as DocumentLoader from '../jsonld/DocumentLoader.ts';
import * as JsonLd from '../jsonld/JsonLd.ts';
import * as Rdfa from '../rdfa/Rdfa.ts';
import * as Microdata from './Microdata.ts';
import { documentBase } from '../rdfa/internal/processor.ts';

const FORMAT_NAME = 'HTML structured data';

const format: Serialization.Format = Serialization.makeFormat({
  name: FORMAT_NAME,
  mediaType: 'text/html',
  mediaTypes: ['text/html', 'application/xhtml+xml'],
  extensions: ['html', 'htm'],
  datasets: false,
});

const trace: Serialization.SpanTarget = { module: 'Structured', format };

/**
 * Options for reading a page's structured data. `baseIri` is the page's
 * address; a `<base href>` in the page is resolved against it.
 *
 * @since 0.7.0
 * @category models
 */
export interface ExtractOptions extends Microdata.ParseOptions {
  /**
   * Loads the remote contexts JSON-LD blocks name (`"@context":
   * "https://schema.org"`). Without one, the `DocumentLoader` service is
   * used if provided, and otherwise a block with a remote context fails.
   */
  readonly documentLoader?: DocumentLoader.Loader;
  /**
   * What a JSON-LD block that is not valid JSON, or fails to convert, does:
   * fail the whole read (`fail`, the default), or drop just that block
   * (`skip`), as a scraper of arbitrary pages wants.
   */
  readonly invalidJsonLd?: 'fail' | 'skip';
}

const parseError = (message: string) =>
  new Serialization.RdfParseError({ format: FORMAT_NAME, message });

const JSON_LD = 'application/ld+json';

const isJsonLdScript = (element: Html.HtmlElement): boolean =>
  Option.exists(
    element.attribute('type'),
    (type) => (type.split(';')[0] ?? '').trim().toLowerCase() === JSON_LD,
  );

const relabel = (prefix: string, graph: Option.Option<Term.Graph>) => (quad: Term.Quad) => {
  const relabelled = Term.mapTerms(quad, (target) =>
    Term.isBlankNode(target) ? Term.blankNode(`${prefix}${target.value}`) : target,
  );
  return Option.isSome(graph) && Term.isDefaultGraph(relabelled.graph)
    ? Term.quad(relabelled.subject, relabelled.predicate, relabelled.object, graph.value)
    : relabelled;
};

/** One JSON-LD block's quads, or its failure as a parse error. */
const blockQuads = (
  json: ReadonlyArray<unknown>,
  base: string,
  options?: ExtractOptions,
): Effect.Effect<ReadonlyArray<Term.Quad>, Serialization.RdfParseError> =>
  JsonLd.toQuads(json, {
    base: base === '' ? Option.none() : Option.some(base),
    ...(options?.documentLoader !== undefined && { documentLoader: options.documentLoader }),
  }).pipe(Effect.mapError((error) => parseError(`JSON-LD script: ${error.message}`)));

/** The JSON values of the page's JSON-LD blocks, an array block giving its elements. */
const scriptValues = (
  scripts: ReadonlyArray<Html.HtmlElement>,
  options?: ExtractOptions,
): Effect.Effect<ReadonlyArray<ReadonlyArray<unknown>>, Serialization.RdfParseError> =>
  Effect.forEach(
    scripts,
    (script) =>
      Result.match(parseJson(script.textContent), {
        onSuccess: (value): Effect.Effect<ReadonlyArray<unknown>, Serialization.RdfParseError> =>
          Effect.succeed(globalThis.Array.isArray(value) ? value : [value]),
        onFailure: (error) =>
          options?.invalidJsonLd === 'skip'
            ? Effect.succeed([])
            : Effect.fail(parseError(`JSON-LD script: invalid JSON: ${error.message}`)),
      }),
    { concurrency: 1 },
  );

/**
 * Reads the JSON-LD `<script type="application/ld+json">` blocks of an
 * already-parsed page, with the page's base IRI. As JSON-LD 1.1's
 * `extractAllScripts`, the blocks are read as one document, so a blank node
 * label names the same node in every block; with `invalidJsonLd: 'skip'`,
 * each block is converted on its own so one bad block drops alone.
 *
 * @since 0.7.0
 * @category parsing
 */
export const embeddedJsonLd = (
  document: Html.HtmlDocument,
  options?: ExtractOptions,
): Effect.Effect<Dataset.Dataset, Serialization.RdfParseError> =>
  Effect.gen(function* () {
    const root = document.children.find(Html.isHtmlElement);
    if (root === undefined) return Dataset.empty;
    const base = documentBase(root, options?.baseIri ?? '');
    const values = yield* scriptValues(
      root.descendants('script', 'html').filter(isJsonLdScript),
      options,
    );
    const nonEmpty = values.filter(Array.isReadonlyArrayNonEmpty);
    const quads =
      options?.invalidJsonLd === 'skip'
        ? Array.flatten(
            yield* Effect.forEach(
              nonEmpty,
              (block) =>
                blockQuads(block, base, options).pipe(
                  Effect.orElseSucceed((): ReadonlyArray<Term.Quad> => []),
                ),
              { concurrency: 1 },
            ),
          )
        : yield* blockQuads(Array.flatten(nonEmpty), base, options);
    const prefix = `${yield* Serialization.blankNodePrefix(options)}j_`;

    return Dataset.fromIterable(quads.map(relabel(prefix, Option.fromUndefinedOr(options?.graph))));
  });

/**
 * Reads everything a parsed page carries: its RDFa, its microdata and its
 * JSON-LD blocks, in one dataset. The prefixes are those the RDFa declares.
 *
 * @since 0.7.0
 * @category parsing
 */
export const extractDocument = (
  document: Html.HtmlDocument,
  options?: ExtractOptions,
): Effect.Effect<Serialization.ParseResult, Serialization.RdfParseError> =>
  Effect.gen(function* () {
    const blankNodePrefix = yield* Serialization.blankNodePrefix(options);
    const scoped = { ...options, blankNodePrefix };
    const rdfa = yield* Rdfa.parseDocument(document, scoped);
    const microdata = yield* Microdata.parseDocument(document, scoped);
    const jsonLd = yield* embeddedJsonLd(document, scoped);

    return {
      ...rdfa,
      dataset: Dataset.union(Dataset.union(rdfa.dataset, microdata.dataset), jsonLd),
    };
  });

/**
 * Parses an HTML page and reads all its structured data: RDFa, microdata and
 * JSON-LD.
 *
 * @since 0.7.0
 * @category parsing
 * @example
 * ```ts
 * import * as Effect from 'effect/Effect';
 * import { Structured } from '@thomasfosterau/effect-rdf/structured';
 *
 * const page = `<html><head>
 *   <script type="application/ld+json">
 *     {"@id": "https://example.org/", "http://schema.org/name": "Example"}
 *   </script>
 * </head><body vocab="http://schema.org/">
 *   <p typeof="Person"><span property="name">Ada</span></p>
 * </body></html>`;
 *
 * const { dataset } = Effect.runSync(
 *   Structured.extractAll(page, { baseIri: 'https://example.org/' }),
 * );
 * // dataset.size === 3
 * ```
 */
export const extractAll = (
  input: string,
  options?: ExtractOptions,
): Effect.Effect<Serialization.ParseResult, Serialization.RdfParseError> =>
  Html.parseDocument(input).pipe(
    Effect.mapError((error) => parseError(error.message)),
    Effect.flatMap((document) => extractDocument(document, options)),
    Serialization.withParseSpan(trace, input),
  );

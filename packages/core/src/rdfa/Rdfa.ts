/**
 * RDFa 1.1 in HTML: the statements an HTML document carries in its
 * `property`, `typeof`, `rel`, `about` and related attributes, read as RDFa
 * Core 1.1 with the HTML+RDFa 1.1 host language rules.
 *
 * @since 0.7.0
 */
import * as Html from '@thomasfosterau/effect-xml/Html';
import * as Effect from 'effect/Effect';
import * as Dataset from '../Dataset.ts';
import * as PrefixMap from '../PrefixMap.ts';
import * as Serialization from '../Serialization.ts';
import * as Term from '../Term.ts';
import * as Processor from './internal/processor.ts';

const FORMAT_NAME = 'RDFa';

/**
 * The HTML+RDFa format description (`text/html`).
 *
 * @since 0.7.0
 * @category formats
 */
export const format: Serialization.Format = Serialization.makeFormat({
  name: FORMAT_NAME,
  mediaType: 'text/html',
  mediaTypes: ['text/html', 'application/xhtml+xml'],
  extensions: ['html', 'htm'],
  datasets: false,
});

const trace: Serialization.SpanTarget = { module: 'Rdfa', format };

/**
 * Options for reading RDFa. `baseIri` is the document's address: a
 * `<base href>` in the document is resolved against it, and the result is
 * the subject of statements about the page itself.
 *
 * @since 0.7.0
 * @category models
 */
export interface ParseOptions extends Serialization.ParseOptions {}

const parseError = (message: string) =>
  new Serialization.RdfParseError({ format: FORMAT_NAME, message });

/**
 * Reads the RDFa in an already-parsed HTML document. The prefixes are those
 * the document declares (`prefix`, `xmlns:`), not the initial context's.
 *
 * @since 0.7.0
 * @category parsing
 */
export const parseDocument = (
  document: Html.HtmlDocument,
  options?: ParseOptions,
): Effect.Effect<Serialization.ParseResult, Serialization.RdfParseError> =>
  Effect.suspend(() => {
    const root = document.children.find(Html.isHtmlElement);
    if (root === undefined) {
      return Effect.succeed({
        dataset: Dataset.empty,
        prefixes: PrefixMap.empty,
        baseIri: options?.baseIri,
      });
    }
    return Effect.try({
      try: () => {
        const baseIri = options?.baseIri ?? '';
        const output = Processor.process(root, {
          baseIri,
          blankNodePrefix: options?.blankNodePrefix ?? Serialization.freshBlankNodePrefix(),
          serializeChildren: (element) => Html.serializeFragment(element.children),
        });
        const graph = options?.graph ?? Term.defaultGraph;
        return {
          dataset: Dataset.fromIterable(
            output.triples.map((t) => new Term.Quad(t.subject, t.predicate, t.object, graph)),
          ),
          prefixes: PrefixMap.make(output.prefixes),
          baseIri: options?.baseIri,
        };
      },
      catch: (e) => {
        if (e instanceof Processor.TooDeep) return parseError(e.message);
        throw e;
      },
    });
  });

/**
 * Parses an HTML document and reads its RDFa.
 *
 * @since 0.7.0
 * @category parsing
 * @example
 * ```ts
 * import * as Effect from 'effect/Effect';
 * import { Rdfa } from '@thomasfosterau/effect-rdf/rdfa';
 *
 * const { dataset } = Effect.runSync(
 *   Rdfa.parse(
 *     '<p vocab="http://schema.org/" typeof="Person"><span property="name">Ada</span></p>',
 *     { baseIri: 'https://example.org/' },
 *   ),
 * );
 * // dataset.size === 2
 * ```
 */
export const parse = (
  input: string,
  options?: ParseOptions,
): Effect.Effect<Serialization.ParseResult, Serialization.RdfParseError> =>
  Html.parseDocument(input).pipe(
    Effect.mapError((error) => parseError(error.message)),
    Effect.flatMap((document) => parseDocument(document, options)),
    Serialization.withParseSpan(trace, input),
  );

/**
 * The RDFa parser.
 *
 * @since 0.7.0
 * @category parsing
 */
export const parser: Serialization.Parser<ParseOptions> = Serialization.makeParser({
  format,
  parse,
});

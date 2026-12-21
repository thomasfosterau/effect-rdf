/**
 * RDFa 1.1: the statements a document carries in its `property`, `typeof`,
 * `rel`, `about` and related attributes, read as RDFa Core 1.1 with the
 * HTML+RDFa 1.1 host language rules for HTML and XHTML, and RDFa Core's
 * XML rules for SVG and other XML.
 *
 * @since 0.7.0
 */
import * as Html from '@thomasfosterau/effect-xml/Html';
import * as Xml from '@thomasfosterau/effect-xml/Xml';
import * as Effect from 'effect/Effect';
import * as Dataset from '../Dataset.ts';
import * as PrefixMap from '../PrefixMap.ts';
import * as Serialization from '../Serialization.ts';
import * as Term from '../Term.ts';
import * as Processor from './internal/processor.ts';
import * as XmlTree from './internal/xml.ts';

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
    return root === undefined
      ? Effect.succeed(emptyResult(options))
      : run(
          () => ({
            root,
            serializeChildren: (element) => Html.serializeFragment(element.children),
            hostLanguage: 'html',
          }),
          options,
        );
  });

const emptyResult = (options?: ParseOptions): Serialization.ParseResult => ({
  dataset: Dataset.empty,
  prefixes: PrefixMap.empty,
  baseIri: options?.baseIri,
});

/** Runs the processor over the tree `prepare` gives, turning its throws into parse errors. */
const run = (
  prepare: () => {
    readonly root: Html.HtmlElement;
    readonly serializeChildren: (element: Html.HtmlElement) => string;
    readonly hostLanguage: 'html' | 'xml';
  },
  options?: ParseOptions,
): Effect.Effect<Serialization.ParseResult, Serialization.RdfParseError> =>
  Effect.try({
    try: () => {
      const { root, serializeChildren, hostLanguage } = prepare();
      const output = Processor.process(root, {
        baseIri: options?.baseIri ?? '',
        blankNodePrefix: options?.blankNodePrefix ?? Serialization.freshBlankNodePrefix(),
        serializeChildren,
        hostLanguage,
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

/**
 * Reads the RDFa in an already-parsed XML document. A root element in the
 * XHTML namespace makes it XHTML+RDFa, with the HTML rules (`lang`, `<base>`,
 * `<head>` and `<body>`); any other root (SVG, generic XML) is read with
 * RDFa Core's XML rules. `rdf:XMLLiteral` values are exclusive-canonical XML.
 *
 * @since 0.7.0
 * @category parsing
 */
export const parseXmlDocument = (
  document: Xml.XmlDocument,
  options?: ParseOptions,
): Effect.Effect<Serialization.ParseResult, Serialization.RdfParseError> =>
  run(() => {
    const converted = XmlTree.fromXml(document);
    return {
      root: converted.root,
      serializeChildren: converted.serializeChildren,
      hostLanguage: converted.isXhtml ? 'html' : 'xml',
    };
  }, options);

/**
 * Parses an XML document (XHTML, SVG or any XML host language) and reads
 * its RDFa.
 *
 * @since 0.7.0
 * @category parsing
 * @example
 * ```ts
 * import * as Effect from 'effect/Effect';
 * import { Rdfa } from '@thomasfosterau/effect-rdf/rdfa';
 *
 * const { dataset } = Effect.runSync(
 *   Rdfa.parseXml(
 *     '<svg xmlns="http://www.w3.org/2000/svg" vocab="http://schema.org/" typeof="ImageObject">' +
 *       '<title property="name">A circle</title></svg>',
 *     { baseIri: 'https://example.org/circle.svg' },
 *   ),
 * );
 * // dataset.size === 2
 * ```
 */
export const parseXml = (
  input: string,
  options?: ParseOptions,
): Effect.Effect<Serialization.ParseResult, Serialization.RdfParseError> =>
  Xml.parse(input).pipe(
    Effect.mapError((error) => parseError(error.message)),
    Effect.flatMap((document) => parseXmlDocument(document, options)),
    Serialization.withParseSpan(trace, input),
  );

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

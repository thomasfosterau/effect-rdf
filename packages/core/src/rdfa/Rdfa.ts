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
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Dataset from '../Dataset.ts';
import * as PrefixMap from '../PrefixMap.ts';
import * as Serialization from '../Serialization.ts';
import * as Term from '../Term.ts';
import * as Processor from './internal/processor.ts';
import * as Writer from './internal/writer.ts';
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
export interface ParseOptions extends Serialization.ParseOptions {
  /**
   * Which graphs to return, as RDFa's `rdfagraph` parameter names them:
   * the `output` graph (the document's statements, the default), the
   * `processor` graph (warnings and errors, each typed `rdfa:Warning` or
   * `rdfa:Error` and its subclass, with a `dcterms:description`), or both.
   * With the processor graph, a document that fails to parse yields an
   * `rdfa:DocumentError` instead of failing.
   */
  readonly rdfaGraph?: 'output' | 'processor' | 'both';
}

const RDF_TYPE = Term.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type');
const RDFA = 'http://www.w3.org/ns/rdfa#';
const DESCRIPTION = Term.namedNode('http://purl.org/dc/terms/description');

type MessageKind = Processor.Message['kind'] | 'DocumentError';

/** The processor graph's statements for a list of messages. */
const processorGraph = (
  messages: ReadonlyArray<{ readonly kind: MessageKind; readonly description: string }>,
  blankNodePrefix: string,
): ReadonlyArray<readonly [Term.BlankNode, Term.NamedNode, Term.Object]> =>
  messages.flatMap(({ kind, description }, index) => {
    const node = Term.blankNode(`${blankNodePrefix}p${index}`);
    const level = kind === 'DocumentError' ? 'Error' : 'Warning';
    return [
      [node, RDF_TYPE, Term.namedNode(`${RDFA}${level}`)],
      [node, RDF_TYPE, Term.namedNode(`${RDFA}${kind}`)],
      [node, DESCRIPTION, Term.literal(description)],
    ] as const;
  });

const wantsProcessor = (options?: ParseOptions) =>
  options?.rdfaGraph === 'processor' || options?.rdfaGraph === 'both';

/** With the processor graph, a document that fails to parse is an `rdfa:DocumentError`. */
const recoverDocumentError = (options?: ParseOptions) => (error: Serialization.RdfParseError) =>
  wantsProcessor(options)
    ? Effect.map(Serialization.blankNodePrefix(options), (blankNodePrefix) => ({
        ...emptyResult(options),
        dataset: Dataset.fromIterable(
          processorGraph(
            [{ kind: 'DocumentError', description: error.message }],
            blankNodePrefix,
          ).map(
            ([blankNode, namedNode, value]) =>
              new Term.Quad(blankNode, namedNode, value, options?.graph ?? Term.defaultGraph),
          ),
        ),
      }))
    : Effect.fail(error);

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
  baseIri: Option.fromUndefinedOr(options?.baseIri),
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
  Effect.flatMap(Serialization.blankNodePrefix(options), (blankNodePrefix) =>
    Effect.try({
      try: () => {
        const { root, serializeChildren, hostLanguage } = prepare();
        const output = Processor.process(root, {
          baseIri: options?.baseIri ?? '',
          blankNodePrefix,
          serializeChildren,
          hostLanguage,
        });
        const graph = options?.graph ?? Term.defaultGraph;
        const statements = [
          ...(options?.rdfaGraph === 'processor'
            ? []
            : output.triples.map(
                (triple) => [triple.subject, triple.predicate, triple.object] as const,
              )),
          ...(wantsProcessor(options) ? processorGraph(output.messages, blankNodePrefix) : []),
        ];
        return {
          dataset: Dataset.fromIterable(
            statements.map(
              ([resource, namedNode, value]) => new Term.Quad(resource, namedNode, value, graph),
            ),
          ),
          prefixes: PrefixMap.make(output.prefixes),
          baseIri: Option.fromUndefinedOr(options?.baseIri),
        };
      },
      catch: (entry) => {
        if (entry instanceof Processor.TooDeep) return parseError(entry.message);
        throw entry;
      },
    }),
  );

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
 * import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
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
    Effect.matchEffect({
      onFailure: recoverDocumentError(options),
      onSuccess: (document) => parseXmlDocument(document, options),
    }),
    Serialization.withParseSpan(trace, input),
  );

/**
 * Parses an HTML document and reads its RDFa.
 *
 * @since 0.7.0
 * @category parsing
 * @example
 * ```ts
 * import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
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
    Effect.matchEffect({
      onFailure: recoverDocumentError(options),
      onSuccess: (document) => parseDocument(document, options),
    }),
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

/**
 * Options for writing RDFa: the prefixes to write CURIEs with (only those
 * used are declared, in a `prefix` attribute), and the element name for
 * each subject (`div` by default).
 *
 * @since 0.7.0
 * @category models
 */
export interface SerializeOptions extends Serialization.SerializeOptions {
  readonly element?: string;
}

const serializeError = (message: string) =>
  new Serialization.RdfSerializeError({ format: FORMAT_NAME, message });

const toSerializeError = (unrepresentable: Writer.Unrepresentable) =>
  serializeError(unrepresentable.message);

/**
 * An element describing one subject in HTML+RDFa, for a document writer to
 * place among its own markup: `about` names the subject, `typeof` lists its
 * named types, and each other statement is a child `<span>` with `property`
 * and `content` (`datatype`, `lang`) or `resource`. `rdf:HTML` and
 * `rdf:XMLLiteral` values are written as the child's markup. The element
 * declares the prefixes its CURIEs use. Fails for triple terms, literals
 * with a base direction, and absolute IRIs RDFa would read as CURIEs.
 *
 * @since 0.7.0
 * @category serializing
 * @example
 * ```ts
 * import * as Effect from 'effect/Effect';
 * import * as Html from '@thomasfosterau/effect-xml/Html';
 * import * as PrefixMap from '@thomasfosterau/effect-rdf/PrefixMap';
 * import * as Term from '@thomasfosterau/effect-rdf/Term';
 * import { Rdfa } from '@thomasfosterau/effect-rdf/rdfa';
 *
 * const ada = Term.namedNode('https://example.org/ada');
 * const element = Effect.runSync(
 *   Rdfa.describe(
 *     [
 *       new Term.Quad(
 *         ada,
 *         Term.namedNode('https://schema.org/name'),
 *         Term.literal('Ada'),
 *         Term.defaultGraph,
 *       ),
 *     ],
 *     ada,
 *     { prefixes: PrefixMap.make({ s: 'https://schema.org/' }) },
 *   ),
 * );
 * Html.serializeFragment([element]);
 * // <div about="https://example.org/ada" prefix="s: https://schema.org/"><span property="s:name" content="Ada"></span></div>
 * ```
 */
export const describe = (
  quads: Iterable<Term.Quad>,
  subject: Term.NamedNode | Term.BlankNode,
  options?: SerializeOptions,
): Effect.Effect<Html.HtmlElement, Serialization.RdfSerializeError> =>
  Effect.suspend(() => {
    const names = new Writer.Names(options?.prefixes ?? PrefixMap.empty);
    const about = Array.fromIterable(quads).filter((quad) => quad.subject.equals(subject));
    return Writer.describe(names, subject, about, options?.element ?? 'div').pipe(
      Effect.map((element) => {
        const prefix = Writer.prefixAttribute(names);
        return prefix === ''
          ? element
          : Writer.element(
              element.name,
              [...element.attributes, Writer.attribute('prefix', prefix)],
              element.children,
            );
      }),
    );
  }).pipe(Effect.mapError(toSerializeError));

/**
 * Writes quads as an HTML+RDFa fragment: a `<div>` declaring the prefixes
 * used, holding one element per subject (see {@link describe}). Reading it
 * back with {@link parse} gives an isomorphic graph. Fails for quads in
 * named graphs, as well as for what {@link describe} cannot write.
 *
 * @since 0.7.0
 * @category serializing
 */
export const serialize = (
  quads: Iterable<Term.Quad>,
  options?: SerializeOptions,
): Effect.Effect<string, Serialization.RdfSerializeError> =>
  Effect.gen(function* () {
    const all = Array.fromIterable(quads);
    const named = all.find((quad) => !Term.isDefaultGraph(quad.graph));
    if (named !== undefined)
      return yield* Effect.fail(
        new Writer.Unrepresentable(
          `RDFa cannot write named graphs (found graph ${named.graph.key})`,
        ),
      );
    const names = new Writer.Names(options?.prefixes ?? PrefixMap.empty);
    const subjects = Array.dedupeWith(
      all.map((quad) => quad.subject),
      (left, right) => left.equals(right),
    );
    const elements = yield* Effect.forEach(
      subjects,
      (subject) => {
        if (Term.isTriple(subject))
          return Effect.fail(new Writer.Unrepresentable('RDFa cannot write a triple term'));
        return Writer.describe(
          names,
          subject,
          all.filter((quad) => quad.subject.equals(subject)),
          options?.element ?? 'div',
        );
      },
      { concurrency: 1 },
    );

    const prefix = Writer.prefixAttribute(names);
    return Html.serializeFragment([
      Writer.element('div', prefix === '' ? [] : [Writer.attribute('prefix', prefix)], elements),
    ]);
  }).pipe(Effect.mapError(toSerializeError));

/**
 * The RDFa serializer: {@link serialize} as a `Serialization.Serializer`.
 *
 * @since 0.7.0
 * @category serializing
 */
export const serializer: Serialization.Serializer<SerializeOptions> = Serialization.makeSerializer({
  format,
  serialize,
});

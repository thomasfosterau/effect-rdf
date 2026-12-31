/**
 * HTML microdata (`itemscope`, `itemtype`, `itemprop`) as RDF, following
 * the W3C Microdata to RDF note, with its `itemprop-reverse` extension.
 *
 * @since 0.7.0
 */
import * as Html from '@thomasfosterau/effect-xml/Html';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Dataset from '../Dataset.ts';
import * as PrefixMap from '../PrefixMap.ts';
import * as Serialization from '../Serialization.ts';
import * as Term from '../Term.ts';
import { documentBase } from '../rdfa/internal/processor.ts';
import * as Converter from './internal/microdata.ts';

const FORMAT_NAME = 'Microdata';

const format: Serialization.Format = Serialization.makeFormat({
  name: FORMAT_NAME,
  mediaType: 'text/html',
  mediaTypes: ['text/html'],
  extensions: ['html', 'htm'],
  datasets: false,
});

const trace: Serialization.SpanTarget = { module: 'Microdata', format };

/**
 * Vocabularies by URI prefix. An item's properties expand against the
 * registry prefix its first type starts with (otherwise against its first
 * type up to the last `/` or `#`), and a property listed with
 * `subPropertyOf` or `equivalentProperty` also states those properties.
 *
 * @since 0.7.0
 * @category models
 */
export type Registry = Converter.Registry;

/**
 * The note's default registry (`http://www.w3.org/ns/md`): schema.org's
 * `additionalType` also states `rdf:type`.
 *
 * @since 0.7.0
 * @category constants
 */
export const defaultRegistry: Registry = {
  'http://schema.org/': {
    properties: {
      additionalType: { subPropertyOf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type' },
    },
  },
  'https://schema.org/': {
    properties: {
      additionalType: { subPropertyOf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type' },
    },
  },
  'http://microformats.org/profile/hcard': {},
};

/**
 * Options for reading microdata. `baseIri` is the page's address; a
 * `<base href>` in the page is resolved against it.
 *
 * @since 0.7.0
 * @category models
 */
export interface ParseOptions extends Serialization.ParseOptions {
  /** The vocabulary registry; {@link defaultRegistry} by default. */
  readonly registry?: Registry;
}

const parseError = (message: string) =>
  new Serialization.RdfParseError({ format: FORMAT_NAME, message });

/**
 * Reads the microdata of an already-parsed page. Fails when an item is,
 * through `itemref`, a property of itself.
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
    const empty = {
      dataset: Dataset.empty,
      prefixes: PrefixMap.empty,
      baseIri: Option.fromUndefinedOr(options?.baseIri),
    };
    if (root === undefined) return Effect.succeed(empty);
    return Effect.flatMap(Serialization.blankNodePrefix(options), (blankNodePrefix) => {
      const prefix = `${blankNodePrefix}m_`;
      return Effect.try({
        try: () => {
          let counter = 0;
          const statements = Converter.convert(
            root,
            documentBase(root, options?.baseIri ?? ''),
            options?.registry ?? defaultRegistry,
            () => Term.blankNode(`${prefix}${counter++}`),
          );
          const graph = options?.graph ?? Term.defaultGraph;
          return {
            ...empty,
            dataset: Dataset.fromIterable(
              statements.map(
                (statement) =>
                  new Term.Quad(statement.subject, statement.predicate, statement.object, graph),
              ),
            ),
          };
        },
        catch: (entry) => {
          if (entry instanceof Converter.Recursion || entry instanceof Converter.TooDeep)
            return parseError(entry.message);
          throw entry;
        },
      });
    });
  });

/**
 * Parses an HTML page and reads its microdata.
 *
 * @since 0.7.0
 * @category parsing
 * @example
 * ```ts
 * import * as Effect from 'effect/Effect';
 * import { Microdata } from '@thomasfosterau/effect-rdf/structured';
 *
 * const { dataset } = Effect.runSync(
 *   Microdata.parse(
 *     '<p itemscope itemtype="http://schema.org/Person"><span itemprop="name">Ada</span></p>',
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
 * An item in the HTML standard's Microdata JSON form: its types, its global
 * identifier (when it has types) and its property values by name. A
 * property value is a string, or an item.
 *
 * @since 0.7.0
 * @category models
 */
export type JsonItem = Converter.JsonItem;

/**
 * The HTML standard's Microdata JSON form of a page: `{ items: [...] }`.
 *
 * @since 0.7.0
 * @category models
 */
export type Json = Converter.JsonDocument;

/**
 * The microdata of an already-parsed page in the HTML standard's JSON form.
 * URL values resolve against `baseIri` and the page's `<base href>`; an
 * item that is, through `itemref`, a property of itself appears as
 * `"ERROR"`, as the standard has it.
 *
 * @since 0.7.0
 * @category conversions
 */
export const toJsonDocument = (
  document: Html.HtmlDocument,
  options?: { readonly baseIri?: string },
): Effect.Effect<Json, Serialization.RdfParseError> =>
  Effect.suspend(() => {
    const root = document.children.find(Html.isHtmlElement);
    if (root === undefined) return Effect.succeed({ items: [] });
    return Effect.try({
      try: () => Converter.toJson(root, documentBase(root, options?.baseIri ?? '')),
      catch: (entry) => {
        if (entry instanceof Converter.TooDeep) return parseError(entry.message);
        throw entry;
      },
    });
  });

/**
 * Parses an HTML page and returns its microdata in the HTML standard's JSON
 * form.
 *
 * @since 0.7.0
 * @category conversions
 * @example
 * ```ts
 * import * as Effect from 'effect/Effect';
 * import { Microdata } from '@thomasfosterau/effect-rdf/structured';
 *
 * const json = Effect.runSync(
 *   Microdata.toJson(
 *     '<p itemscope itemtype="https://schema.org/Person"><span itemprop="name">Ada</span></p>',
 *   ),
 * );
 * // { items: [{ type: ['https://schema.org/Person'], properties: { name: ['Ada'] } }] }
 * ```
 */
export const toJson = (
  input: string,
  options?: { readonly baseIri?: string },
): Effect.Effect<Json, Serialization.RdfParseError> =>
  Html.parseDocument(input).pipe(
    Effect.mapError((error) => parseError(error.message)),
    Effect.flatMap((document) => toJsonDocument(document, options)),
  );

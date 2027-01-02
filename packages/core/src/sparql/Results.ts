/**
 * SPARQL query results: the result models returned by the engine and the
 * standard results formats — JSON (`application/sparql-results+json`), XML
 * (`application/sparql-results+xml`), CSV and TSV — with streaming
 * serialisers and parsers, including SPARQL 1.2 triple terms and directional
 * language-tagged strings.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import type * as ParseError from '@thomasfosterau/effect-parse/ParseError';
import * as Parser from '@thomasfosterau/effect-parse/Parser';
import * as Serialization from '../Serialization.ts';
import { isLangTag } from '../LanguageTag.ts';
import * as Term from '../Term.ts';
import { blankNodeLabel } from '../ntriples/Lexical.ts';
import * as TermJson from '../TermJson.ts';
import * as XmlParser from '../rdfxml/Xml.ts';
import * as B from './Bindings.ts';
import * as JsonText from '../internal/json.ts';
import * as TextResults from './internal/textResults.ts';

type Bindings = B.Bindings;

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * The result of a `SELECT` query: the projected variables and a (lazy)
 * stream of solutions.
 *
 * @since 0.1.0
 * @category models
 */
export interface SelectResult<E = never> {
  readonly _tag: 'Select';
  readonly variables: ReadonlyArray<Term.Variable>;
  readonly bindings: Stream.Stream<Bindings, E>;
}

/**
 * The result of an `ASK` query.
 *
 * @since 0.1.0
 * @category models
 */
export interface AskResult {
  readonly _tag: 'Ask';
  readonly value: boolean;
}

/**
 * The result of a `CONSTRUCT` or `DESCRIBE` query: a (lazy, duplicate-free)
 * stream of triples (as quads in the default graph).
 *
 * @since 0.1.0
 * @category models
 */
export interface GraphResult<E = never> {
  readonly _tag: 'Graph';
  readonly quads: Stream.Stream<Term.Quad, E>;
}

/**
 * Any query result.
 *
 * @since 0.1.0
 * @category models
 */
export type QueryResult<E = never> = SelectResult<E> | AskResult | GraphResult<E>;

/**
 * A fully materialised solution sequence (e.g. a parsed results document).
 *
 * @since 0.1.0
 * @category models
 */
export interface ResultSet {
  readonly _tag: 'ResultSet';
  readonly variables: ReadonlyArray<string>;
  readonly bindings: ReadonlyArray<Bindings>;
}

/**
 * A boolean (`ASK`) result document.
 *
 * @since 0.1.0
 * @category models
 */
export interface BooleanResult {
  readonly _tag: 'Boolean';
  readonly value: boolean;
}

/**
 * A parsed results document.
 *
 * @since 0.1.0
 * @category models
 */
export type ParsedResult = ResultSet | BooleanResult;

/**
 * Materialises a `SELECT` result.
 *
 * @since 0.1.0
 * @category conversions
 */
export const collect = <E>(result: SelectResult<E>): Effect.Effect<ResultSet, E> =>
  Effect.map(Stream.runCollect(result.bindings), (bindings) => ({
    _tag: 'ResultSet' as const,
    variables: result.variables.map((variable) => variable.value),
    bindings,
  }));

/**
 * Turns a materialised result set back into a streaming `SelectResult`.
 *
 * @since 0.1.0
 * @category conversions
 */
export const fromResultSet = (set: ResultSet): SelectResult => ({
  _tag: 'Select',
  variables: set.variables.map((variable) => Term.variable(variable)),
  bindings: Stream.fromIterable(set.bindings),
});

// -----------------------------------------------------------------------------
// Errors and formats
// -----------------------------------------------------------------------------

/**
 * An error parsing a results document. The text formats (TSV and CSV)
 * report the 1-based `line` and `column` of the error.
 *
 * @since 0.1.0
 * @category errors
 */
export class ResultsParseError extends Schema.TaggedError<
  ResultsParseError,
  { readonly brand: unique symbol }
>()('ResultsParseError', {
  format: Schema.String,
  message: Schema.String,
  line: Schema.optional(Schema.Int),
  column: Schema.optional(Schema.Int),
}) {}

/** The last line of a rendered `ParseError`: what was expected and found. */
const parseErrorSummary = (error: ParseError.ParseError): string =>
  error.message.slice(error.message.lastIndexOf('\n') + 1);

/**
 * Metadata of a results format.
 *
 * @since 0.1.0
 * @category models
 */
export interface ResultsFormat {
  readonly name: string;
  readonly mediaType: string;
  readonly mediaTypes: ReadonlyArray<string>;
  readonly extensions: ReadonlyArray<string>;
  /** Whether the format can represent boolean (`ASK`) results. */
  readonly booleans: boolean;
}

/**
 * A results format: streaming serialiser and parser.
 *
 * @since 0.1.0
 * @category models
 */
export interface ResultsCodec {
  readonly format: ResultsFormat;
  /** Serialises a (streaming) select or ask result to text chunks. */
  readonly serialize: <E>(result: SelectResult<E> | AskResult) => Stream.Stream<string, E>;
  /** Serialises a materialised result to a string. */
  readonly serializeString: (result: ParsedResult | AskResult) => string;
  /** Parses a complete document. */
  readonly parse: (input: string) => Effect.Effect<ParsedResult, ResultsParseError>;
}

const toSelect = (result: ParsedResult | AskResult): SelectResult | AskResult =>
  Predicate.isTagged(result, 'ResultSet')
    ? fromResultSet(result)
    : Predicate.isTagged(result, 'Boolean')
      ? { _tag: 'Ask', value: result.value }
      : result;

// The chunks come from an in-memory serializer that does not fail, so `runSync` returns.
const stringify = <E>(chunks: Stream.Stream<string, E>): string =>
  Effect.runSync(Stream.mkString(chunks));

const ordered = <E>(
  result: SelectResult<E>,
  row: (b: Bindings, index: number) => string,
): Stream.Stream<string, E> =>
  Stream.map(result.bindings, (bindings, index) => row(bindings, index));

// -----------------------------------------------------------------------------
// JSON
// -----------------------------------------------------------------------------

/**
 * The JSON encoding of an RDF term in SPARQL results (re-exported from core's
 * `TermJson.GroundTerm`).
 *
 * @since 0.1.0
 * @category json
 */
export type JsonTerm = TermJson.GroundTerm;

/**
 * Schema of an RDF term in SPARQL JSON results (SPARQL 1.2, including
 * triple terms; core's `TermJson.GroundTermSchema`).
 *
 * @since 0.1.0
 * @category json
 */
export const JsonTermSchema: Schema.Codec<JsonTerm> = TermJson.GroundTermSchema;

/**
 * The type `JsonTermSchema` decodes to (the same as `JsonTerm`).
 *
 * @since 0.1.0
 * @category json
 */
export type JsonTermSchema = typeof JsonTermSchema.Type;

/**
 * Schema of a SPARQL JSON results document.
 *
 * @since 0.1.0
 * @category json
 */
export const JsonResultsSchema = Schema.Struct({
  head: Schema.Struct({
    vars: Schema.optional(Schema.Array(Schema.String)),
    link: Schema.optional(Schema.Array(Schema.String)),
  }),
  results: Schema.optional(
    Schema.Struct({
      bindings: Schema.Array(Schema.Record(Schema.String, JsonTermSchema)),
    }),
  ),
  boolean: Schema.optional(Schema.Boolean),
}).check(
  Schema.makeFilter(
    Predicate.xor(
      (doc) => doc.results !== undefined,
      (doc) => doc.boolean !== undefined,
    ),
    {
      identifier: 'JsonResultsBody',
      title: 'SPARQL JSON results body',
      description:
        'A document contains either "results" for SELECT or "boolean" for ASK, never both.',
      expected: 'exactly one of "results" or "boolean"',
    },
  ),
);

/**
 * @since 0.1.0
 * @category json
 */
export type JsonResults = JsonResultsSchema;

/**
 * The type `JsonResultsSchema` decodes to (the same as `JsonResults`).
 *
 * @since 0.1.0
 * @category json
 */
export type JsonResultsSchema = typeof JsonResultsSchema.Type;

/**
 * Encodes a term as SPARQL JSON (core's `Term.toJson`).
 *
 * @since 0.1.0
 * @category json
 */
export const termToJson = (groundTerm: Term.GroundTerm): JsonTerm => Term.toJson(groundTerm);

/**
 * Decodes a SPARQL JSON term (core's `Term.fromJson`); the positions of a
 * triple term are trusted.
 *
 * @since 0.1.0
 * @category json
 */
export const termFromJson = (groundTerm: JsonTerm): Term.GroundTerm => Term.fromJson(groundTerm);

const decodeJsonResults = Schema.decodeUnknownResult(JsonResultsSchema);

const jsonFormat: ResultsFormat = {
  name: 'SPARQL Results JSON',
  mediaType: 'application/sparql-results+json',
  mediaTypes: ['application/sparql-results+json', 'application/json'],
  extensions: ['srj', 'json'],
  booleans: true,
};

const serializeJson = <E>(result: SelectResult<E> | AskResult): Stream.Stream<string, E> => {
  if (Predicate.isTagged(result, 'Ask')) {
    return Stream.succeed(`{"head":{},"boolean":${result.value}}\n`);
  }
  const vars = result.variables.map((variable) => variable.value);
  const head = `{"head":{"vars":${JsonText.stringify(vars)}},"results":{"bindings":[`;
  return Stream.concat(
    Stream.concat(
      Stream.succeed(head),
      ordered(result, (bindings, index) => {
        const row: Record<string, JsonTerm> = {};
        vars.forEach((value) => {
          const groundTerm = bindings.map.get(value);
          if (groundTerm !== undefined) row[value] = termToJson(groundTerm);
        });
        // Variables bound but not projected are not serialised.
        return `${index > 0 ? ',' : ''}\n${JsonText.stringify(row)}`;
      }),
    ),
    Stream.succeed('\n]}}\n'),
  );
};

const parseJson = (input: string): Effect.Effect<ParsedResult, ResultsParseError> =>
  Effect.suspend((): Effect.Effect<ParsedResult, ResultsParseError> => {
    const err = (message: string) =>
      Effect.fail(new ResultsParseError({ format: 'json', message }));
    const raw = JsonText.parse(input);
    if (Result.isFailure(raw)) return err(`Invalid JSON: ${raw.failure}`);
    const decoded = decodeJsonResults(raw.success);
    if (Result.isFailure(decoded)) return err(decoded.failure.message);
    const doc = decoded.success;
    if (doc.boolean !== undefined)
      return Effect.succeed({ _tag: 'Boolean', value: doc.boolean } as const);
    if (doc.results === undefined) return err('Missing results');
    return Effect.succeed({
      _tag: 'ResultSet',
      variables: doc.head.vars ?? [],
      bindings: doc.results.bindings.map((row) =>
        B.fromEntries(
          Record.toEntries(row).map(([key, value]) => [key, termFromJson(value)] as const),
        ),
      ),
    } as const);
  });

/**
 * SPARQL 1.1 Query Results JSON Format.
 *
 * @since 0.1.0
 * @category formats
 */
export const Json: ResultsCodec = {
  format: jsonFormat,
  serialize: serializeJson,
  serializeString: (result) => stringify(serializeJson(toSelect(result))),
  parse: parseJson,
};

// -----------------------------------------------------------------------------
// XML
// -----------------------------------------------------------------------------

const SRX = 'http://www.w3.org/2005/sparql-results#';
const ITS = 'http://www.w3.org/2005/11/its';

const xmlLiteral = (literal: Term.Literal): string => {
  const attrs =
    literal.language !== ''
      ? ` xml:lang="${XmlParser.escapeAttribute(literal.language)}"${Option.isSome(literal.direction) ? ` its:dir="${literal.direction.value}"` : ''}`
      : literal.datatype.value !== Term.XSD_STRING
        ? ` datatype="${XmlParser.escapeAttribute(literal.datatype.value)}"`
        : '';
  return `<literal${attrs}>${XmlParser.escapeText(literal.value)}</literal>`;
};

/** A term as an XML results element. Plain branches: it runs for every term of every row. */
const xmlTerm = (groundTerm: Term.GroundTerm): string => {
  if (Term.isLiteral(groundTerm)) return xmlLiteral(groundTerm);
  if (Term.isNamedNode(groundTerm)) return `<uri>${XmlParser.escapeText(groundTerm.value)}</uri>`;
  if (Term.isBlankNode(groundTerm))
    return `<bnode>${XmlParser.escapeText(groundTerm.value)}</bnode>`;
  return `<triple><subject>${xmlTerm(groundTerm.subject)}</subject><predicate>${xmlTerm(groundTerm.predicate)}</predicate><object>${xmlTerm(groundTerm.object)}</object></triple>`;
};

const serializeXml = <E>(result: SelectResult<E> | AskResult): Stream.Stream<string, E> => {
  const open = `<?xml version="1.0"?>\n<sparql xmlns="${SRX}" xmlns:its="${ITS}">\n`;
  if (Predicate.isTagged(result, 'Ask')) {
    return Stream.succeed(`${open}<head/>\n<boolean>${result.value}</boolean>\n</sparql>\n`);
  }
  const vars = result.variables.map((variable) => variable.value);
  const head = `${open}<head>${vars.map((value) => `<variable name="${XmlParser.escapeAttribute(value)}"/>`).join('')}</head>\n<results>\n`;
  return Stream.concat(
    Stream.concat(
      Stream.succeed(head),
      ordered(result, (bindings) => {
        const cells = vars.map((value) => {
          const groundTerm = bindings.map.get(value);
          return groundTerm === undefined
            ? ''
            : `<binding name="${XmlParser.escapeAttribute(value)}">${xmlTerm(groundTerm)}</binding>`;
        });
        return `<result>${cells.join('')}</result>\n`;
      }),
    ),
    Stream.succeed('</results>\n</sparql>\n'),
  );
};

const elements = (element: XmlParser.Element): Array<XmlParser.Element> =>
  element.children.filter((child): child is XmlParser.Element =>
    Predicate.isTagged(child, 'Element'),
  );

const textOf = (element: XmlParser.Element): string =>
  element.children.map((child) => (Predicate.isTagged(child, 'Text') ? child.value : '')).join('');

/** An attribute's value, by local name (and namespace, when given). */
const attribute = (element: XmlParser.Element, local: string, ns?: string): Option.Option<string> =>
  Option.map(
    Array.findFirst(
      element.attributes,
      (value) =>
        value.localName === local && (ns === undefined || Option.contains(value.namespace, ns)),
    ),
    (value) => value.value,
  );

const XML_NS = 'http://www.w3.org/XML/1998/namespace';

const xmlTriplePart = (element: XmlParser.Element, name: string): Term.GroundTerm => {
  const findResult = elements(element).find((current) => current.localName === name);
  const inner = findResult === undefined ? undefined : elements(findResult)[0];
  if (inner === undefined) {
    throw new ResultsParseError({ format: 'xml', message: `Missing ${name} in triple term` });
  }
  return xmlToTerm(inner);
};

const xmlToTerm = (element: XmlParser.Element): Term.GroundTerm => {
  return Match.value(element.localName).pipe(
    Match.when('uri', (): Term.GroundTerm => Term.namedNode(textOf(element))),
    Match.when('bnode', () => Term.blankNode(textOf(element))),
    Match.when('literal', () => {
      const lang = Option.getOrElse(attribute(element, 'lang', XML_NS), () => '');
      const dir = Option.orElse(attribute(element, 'dir', ITS), () => attribute(element, 'dir'));
      const datatype = attribute(element, 'datatype');
      if (lang !== '' && !isLangTag(lang)) {
        throw new ResultsParseError({ format: 'xml', message: `Invalid xml:lang "${lang}"` });
      }
      if (lang !== '') {
        return Option.isSome(dir) && (dir.value === 'ltr' || dir.value === 'rtl')
          ? Term.literal(textOf(element), { language: lang, direction: dir.value })
          : Term.literal(textOf(element), lang);
      }
      return Option.isSome(datatype)
        ? Term.literal(textOf(element), Term.namedNode(datatype.value))
        : Term.literal(textOf(element));
    }),
    // The XML results grammar puts a subject, an IRI predicate and an object in a triple
    // term's three parts; like the other formats, the parts are not checked again.
    Match.when('triple', () =>
      Term.triple<any, any, any>(
        xmlTriplePart(element, 'subject'),
        xmlTriplePart(element, 'predicate'),
        xmlTriplePart(element, 'object'),
      ),
    ),
    Match.orElse((name) => {
      throw new ResultsParseError({
        format: 'xml',
        message: `Unexpected element <${name}>`,
      });
    }),
  );
};

const parseXml = (input: string): Effect.Effect<ParsedResult, ResultsParseError> =>
  Effect.suspend((): Effect.Effect<ParsedResult, ResultsParseError> => {
    const doc = XmlParser.parseResult(input);
    if (Result.isFailure(doc)) {
      return Effect.fail(new ResultsParseError({ format: 'xml', message: doc.failure.message }));
    }
    return Effect.try({
      try: (): ParsedResult => {
        const root = doc.success.root;
        const head = elements(root).find((element) => element.localName === 'head');
        const vars =
          head === undefined
            ? []
            : elements(head)
                .filter((element) => element.localName === 'variable')
                .map((element) => Option.getOrElse(attribute(element, 'name'), () => ''));
        const boolean = elements(root).find((element) => element.localName === 'boolean');
        if (boolean !== undefined) {
          return { _tag: 'Boolean', value: textOf(boolean).trim() === 'true' } as const;
        }
        const results = elements(root).find((element) => element.localName === 'results');
        const bindings = (results === undefined ? [] : elements(results)).map((element) =>
          B.fromEntries(
            elements(element)
              .filter((current) => current.localName === 'binding')
              .map(
                (current) =>
                  [
                    Option.getOrElse(attribute(current, 'name'), () => ''),
                    xmlToTerm(
                      Option.getOrThrowWith(
                        Array.head(elements(current)),
                        () =>
                          new ResultsParseError({
                            format: 'xml',
                            message: 'Missing term in binding',
                          }),
                      ),
                    ),
                  ] as const,
              ),
          ),
        );
        return { _tag: 'ResultSet', variables: vars, bindings } as const;
      },
      catch: (cause) =>
        new ResultsParseError({
          format: 'xml',
          message: Predicate.isError(cause) ? cause.message : String(cause),
        }),
    });
  });

/**
 * SPARQL Query Results XML Format.
 *
 * @since 0.1.0
 * @category formats
 */
export const Xml: ResultsCodec = {
  format: {
    name: 'SPARQL Results XML',
    mediaType: 'application/sparql-results+xml',
    mediaTypes: ['application/sparql-results+xml', 'application/xml', 'text/xml'],
    extensions: ['srx', 'xml'],
    booleans: true,
  },
  serialize: serializeXml,
  serializeString: (result) => stringify(serializeXml(toSelect(result))),
  parse: parseXml,
};

// -----------------------------------------------------------------------------
// TSV
// -----------------------------------------------------------------------------

const XSD = 'http://www.w3.org/2001/XMLSchema#';

/**
 * Formats a term in the Turtle / SPARQL syntax used by TSV results.
 *
 * @since 0.1.0
 * @category tsv
 */
export const termToTsv = (groundTerm: Term.GroundTerm): string => {
  if (Term.isLiteral(groundTerm) && groundTerm.language === '') {
    const dt = groundTerm.datatype.value;
    if (dt === `${XSD}integer` && /^[+-]?\d+$/.test(groundTerm.value)) return groundTerm.value;
    if (dt === `${XSD}decimal` && /^[+-]?\d*\.\d+$/.test(groundTerm.value)) return groundTerm.value;
    if (dt === `${XSD}double` && /^[+-]?(\d+\.?\d*|\.\d+)[eE][+-]?\d+$/.test(groundTerm.value))
      return groundTerm.value;
    if (dt === `${XSD}boolean` && (groundTerm.value === 'true' || groundTerm.value === 'false'))
      return groundTerm.value;
  }
  if (Term.isTriple(groundTerm)) {
    return `<<( ${termToTsv(groundTerm.subject)} ${termToTsv(groundTerm.predicate)} ${termToTsv(groundTerm.object)} )>>`;
  }
  // A label that is not a valid BLANK_NODE_LABEL is encoded, one to one.
  if (Term.isBlankNode(groundTerm)) return `_:${blankNodeLabel(groundTerm.value)}`;
  return groundTerm.key.replace(/\t/g, '\\t');
};

/**
 * Parses a term written in the Turtle / SPARQL syntax used by TSV results
 * (IRIs in `<>`, blank nodes, quoted literals, numbers, booleans, triple
 * terms).
 *
 * @since 0.1.0
 * @category tsv
 */
export const parseTerm = (text: string): Option.Option<Term.GroundTerm> =>
  Result.getSuccess(Parser.parse(TextResults.groundTerm, text));

/** The layout of a delimited (TSV / CSV) results document. */
interface Delimited {
  readonly separator: string;
  readonly newline: string;
  readonly header: (variable: string) => string;
  readonly cell: (t: Term.GroundTerm) => string;
}

const serializeDelimited =
  (layout: Delimited) =>
  <E>(result: SelectResult<E> | AskResult): Stream.Stream<string, E> => {
    if (Predicate.isTagged(result, 'Ask'))
      return Stream.succeed(`${result.value}${layout.newline}`);
    const vars = result.variables.map((variable) => variable.value);
    return Stream.concat(
      Stream.succeed(`${vars.map(layout.header).join(layout.separator)}${layout.newline}`),
      ordered(result, (bindings) => {
        const cells = vars.map((value) => {
          const groundTerm = bindings.map.get(value);
          return groundTerm === undefined ? '' : layout.cell(groundTerm);
        });
        return `${cells.join(layout.separator)}${layout.newline}`;
      }),
    );
  };

const serializeTsv = serializeDelimited({
  separator: '\t',
  newline: '\n',
  header: (value) => `?${value}`,
  cell: termToTsv,
});

const splitLines = (input: string): Array<string> => {
  const lines = input.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
};

const parseTsv = (input: string): Effect.Effect<ParsedResult, ResultsParseError> =>
  Effect.suspend((): Effect.Effect<ParsedResult, ResultsParseError> => {
    const [header, ...rows] = splitLines(input);
    if (header === undefined) {
      return Effect.fail(new ResultsParseError({ format: 'tsv', message: 'Empty document' }));
    }
    const first = header.trim();
    if (first === 'true' || first === 'false') {
      return Effect.succeed({ _tag: 'Boolean', value: first === 'true' } as const);
    }
    const vars = header.split('\t').map((part) => part.trim().replace(/^[?$]/, ''));
    const bindings: Array<Bindings> = [];
    // The first invalid cell, if any (the rows before it are parsed on the way).
    const failure = Array.findFirst(rows, (line, index) =>
      Result.match(tsvRow(vars, line, index + 2), {
        onFailure: Option.some,
        onSuccess: (other) => {
          bindings.push(other);
          return Option.none();
        },
      }),
    );
    return Option.isSome(failure)
      ? Effect.fail(failure.value)
      : Effect.succeed({ _tag: 'ResultSet', variables: vars, bindings } as const);
  });

/** A TSV row (on 1-based line `line`) as a solution, or the error at its first invalid cell. */
const tsvRow = (
  vars: ReadonlyArray<string>,
  line: string,
  lineNumber: number,
): Result.Result<Bindings, ResultsParseError> => {
  const cells = line.split('\t');
  const entries: Array<readonly [string, Term.GroundTerm]> = [];
  let offset = 0;
  const failure = Array.findFirst(vars, (value, index) => {
    const cell = cells[index] ?? '';
    const start = offset;
    offset += cell.length + 1;
    if (cell.trim() === '') return Option.none();
    const result = Parser.parse(TextResults.groundTerm, cell);
    if (Result.isFailure(result)) {
      return Option.some(
        new ResultsParseError({
          format: 'tsv',
          message: `Invalid term: ${cell.trim()}: ${parseErrorSummary(result.failure)}`,
          line: lineNumber,
          column: start + result.failure.position.column,
        }),
      );
    }
    entries.push([value, result.success]);
    return Option.none();
  });
  return Option.isSome(failure)
    ? Result.fail(failure.value)
    : Result.succeed(B.fromEntries(entries));
};

/**
 * SPARQL 1.1 Query Results TSV Format.
 *
 * @since 0.1.0
 * @category formats
 */
export const Tsv: ResultsCodec = {
  format: {
    name: 'SPARQL Results TSV',
    mediaType: 'text/tab-separated-values',
    mediaTypes: ['text/tab-separated-values'],
    extensions: ['tsv'],
    booleans: true,
  },
  serialize: serializeTsv,
  serializeString: (result) => stringify(serializeTsv(toSelect(result))),
  parse: parseTsv,
};

// -----------------------------------------------------------------------------
// CSV
// -----------------------------------------------------------------------------

const csvField = (text: string): string =>
  /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;

/** A term as a CSV cell. Plain branches: it runs for every term of every row. */
const csvTerm = (groundTerm: Term.GroundTerm): string => {
  if (Term.isNamedNode(groundTerm) || Term.isLiteral(groundTerm)) return groundTerm.value;
  if (Term.isBlankNode(groundTerm)) return `_:${groundTerm.value}`;
  return `<<( ${termToTsv(groundTerm.subject)} ${termToTsv(groundTerm.predicate)} ${termToTsv(groundTerm.object)} )>>`;
};

const serializeCsv = serializeDelimited({
  separator: ',',
  newline: '\r\n',
  header: csvField,
  cell: (groundTerm) => csvField(csvTerm(groundTerm)),
});

/**
 * Interprets a CSV cell. The CSV format is lossy: blank nodes are recognised
 * by `_:`, absolute IRIs (with a scheme) become IRIs, numbers and booleans
 * become typed literals and everything else a plain string.
 */
const csvCell = (cell: string): Term.GroundTerm => {
  if (cell.startsWith('_:')) return Term.blankNode(cell.slice(2));
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:[^\s]*$/.test(cell) && !/^\d/.test(cell)) {
    return Term.namedNode(cell);
  }
  if (/^[+-]?\d+$/.test(cell)) return Term.literal(cell, Term.namedNode(`${XSD}integer`));
  if (/^[+-]?\d*\.\d+$/.test(cell)) return Term.literal(cell, Term.namedNode(`${XSD}decimal`));
  if (/^[+-]?(\d+\.?\d*|\.\d+)[eE][+-]?\d+$/.test(cell)) {
    return Term.literal(cell, Term.namedNode(`${XSD}double`));
  }
  return Term.literal(cell);
};

const parseCsv = (input: string): Effect.Effect<ParsedResult, ResultsParseError> =>
  Effect.suspend((): Effect.Effect<ParsedResult, ResultsParseError> => {
    const parsed = Parser.parse(TextResults.csvRows, input);
    if (Result.isFailure(parsed)) {
      const { line, column } = parsed.failure.position;
      return Effect.fail(
        new ResultsParseError({
          format: 'csv',
          message: parseErrorSummary(parsed.failure),
          line,
          column,
        }),
      );
    }
    const [first, ...rows] = parsed.success;
    if (first === undefined) {
      return Effect.fail(new ResultsParseError({ format: 'csv', message: 'Empty document' }));
    }
    const [only, ...others] = first;
    if (
      only !== undefined &&
      Array.isReadonlyArrayEmpty(others) &&
      (only.value === 'true' || only.value === 'false')
    ) {
      return Effect.succeed({ _tag: 'Boolean', value: only.value === 'true' } as const);
    }
    const vars = first.map((current) => current.value);
    const bindings = rows.map((row) =>
      B.fromEntries(
        vars.map((value, index) => {
          const cell = row[index];
          return [
            value,
            cell === undefined || (cell.value === '' && !cell.quoted)
              ? undefined
              : csvCell(cell.value),
          ] as const;
        }),
      ),
    );
    return Effect.succeed({ _tag: 'ResultSet', variables: vars, bindings } as const);
  });

/**
 * SPARQL 1.1 Query Results CSV Format (lossy: parsing recovers IRIs, blank
 * nodes, numbers and strings heuristically).
 *
 * @since 0.1.0
 * @category formats
 */
export const Csv: ResultsCodec = {
  format: {
    name: 'SPARQL Results CSV',
    mediaType: 'text/csv',
    mediaTypes: ['text/csv'],
    extensions: ['csv'],
    booleans: true,
  },
  serialize: serializeCsv,
  serializeString: (result) => stringify(serializeCsv(toSelect(result))),
  parse: parseCsv,
};

// -----------------------------------------------------------------------------
// Registry and negotiation
// -----------------------------------------------------------------------------

/**
 * All results formats, in order of preference.
 *
 * @since 0.1.0
 * @category formats
 */
export const codecs: ReadonlyArray<ResultsCodec> = [Json, Xml, Csv, Tsv];

/**
 * Finds a results codec for a media type (parameters are ignored).
 *
 * @since 0.1.0
 * @category formats
 */
export const codecFor = (mediaType: string): Option.Option<ResultsCodec> => {
  const mt = (mediaType.split(';')[0] ?? '').trim().toLowerCase();
  return Option.fromNullishOr(codecs.find((codec) => codec.format.mediaTypes.includes(mt)));
};

/**
 * Finds a results codec for a file extension.
 *
 * @since 0.1.0
 * @category formats
 */
export const codecForExtension = (extension: string): Option.Option<ResultsCodec> => {
  const ext = extension.replace(/^\./, '').toLowerCase();
  return Option.fromNullishOr(codecs.find((codec) => codec.format.extensions.includes(ext)));
};

/**
 * Chooses the best results codec for an HTTP `Accept` header.
 *
 * @since 0.1.0
 * @category formats
 */
export const negotiate = (accept?: string): Option.Option<ResultsCodec> =>
  Option.flatMap(
    Serialization.negotiate(
      Option.fromUndefinedOr(accept),
      codecs.flatMap((codec) => codec.format.mediaTypes),
    ),
    codecFor,
  );

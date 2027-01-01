import * as Dataset from '../../Dataset.ts';
import * as PrefixMap from '../../PrefixMap.ts';
import * as Serialization from '../../Serialization.ts';
import * as Term from '../../Term.ts';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Iterable from 'effect/Iterable';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Stream from 'effect/Stream';
import * as Lexical from '../Lexical.ts';
import { LineParser, splitLines, SyntaxFailure } from './lineParser.ts';

/** @internal */
export interface Syntax {
  readonly name: string;
  readonly quads: boolean;
  /** The span prefix and format for tracing (`<module>.parse`, …). */
  readonly trace: Serialization.SpanTarget;
}

const makeLineParser = (
  syntax: Syntax,
  blankNodePrefix: string,
  options?: Serialization.ParseOptions,
): LineParser =>
  new LineParser({
    quads: syntax.quads,
    blankNodePrefix,
    graph: options?.graph ?? Term.defaultGraph,
  });

const toParseError =
  (syntax: Syntax) =>
  (cause: unknown): Serialization.RdfParseError =>
    cause instanceof SyntaxFailure
      ? new Serialization.RdfParseError({
          format: syntax.name,
          message: cause.message,
          line: cause.line,
          column: cause.column,
        })
      : new Serialization.RdfParseError({ format: syntax.name, message: String(cause) });

const stripBom = (line: string, lineNumber: number): string =>
  lineNumber === 1 && line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;

/**
 * Parses a whole document synchronously into an array of quads, in document
 * order.
 *
 * @internal
 */
export const parseQuads = (
  syntax: Syntax,
  input: string,
  options?: Serialization.ParseOptions,
): Effect.Effect<Array<Term.Quad>, Serialization.RdfParseError> =>
  Effect.flatMap(Serialization.blankNodePrefix(options), (blankNodePrefix) =>
    Effect.try({
      try: () => parseLines(makeLineParser(syntax, blankNodePrefix, options), input),
      catch: toParseError(syntax),
    }),
  );

/** The statements of every line of `input`, in order (throws a `SyntaxFailure`). */
const parseLines = (parser: LineParser, input: string): Array<Term.Quad> => {
  const out: Array<Term.Quad> = [];
  splitLines(input).forEach((line, index) => {
    const option = parser.parseLine(stripBom(line, index + 1), index + 1);
    if (Option.isSome(option)) out.push(option.value);
  });
  return out;
};

/** @internal */
export const parse = (
  syntax: Syntax,
  input: string,
  options?: Serialization.ParseOptions,
): Effect.Effect<Serialization.ParseResult, Serialization.RdfParseError> =>
  Effect.map(parseQuads(syntax, input, options), (quads) => ({
    dataset: Dataset.fromIterable(quads),
    prefixes: PrefixMap.empty,
    baseIri: Option.none(),
  })).pipe(Serialization.withParseSpan(syntax.trace, input));

/** @internal */
export const parseStream =
  (syntax: Syntax) =>
  <E, R>(
    input: Stream.Stream<string, E, R>,
    options?: Serialization.ParseOptions,
  ): Stream.Stream<Term.Quad, Serialization.RdfParseError | E, R> =>
    Stream.unwrap(
      Effect.map(Serialization.blankNodePrefix(options), (blankNodePrefix) => {
        const parser = makeLineParser(syntax, blankNodePrefix, options);
        return input.pipe(
          Stream.splitLines,
          Stream.mapAccumArrayEffect(
            () => 0,
            (lineNumber, lines) =>
              Effect.try({
                try: () => {
                  const out: Array<Term.Quad> = [];
                  let currentLineNumber = lineNumber;
                  Array.forEach(lines, (line) => {
                    currentLineNumber++;
                    const option = parser.parseLine(
                      stripBom(line, currentLineNumber),
                      currentLineNumber,
                    );
                    if (Option.isSome(option)) out.push(option.value);
                  });
                  return [currentLineNumber, out] as const;
                },
                catch: toParseError(syntax),
              }),
          ),
        );
      }),
    ).pipe(Serialization.withStreamSpan(syntax.trace, 'parseStream'));

/**
 * Options for the N-Triples and N-Quads serializers.
 *
 * @since 0.1.0
 * @category models
 */
export interface SerializeOptions extends Serialization.SerializeOptions {
  /**
   * Sort statements (by graph, subject, predicate, object) for a fully
   * deterministic document. Defaults to `false`, which keeps input order.
   * Ignored by `serializeStream`.
   */
  readonly sort?: boolean;
}

class SerializeFailure extends Error {}

const checkIri = (term: Term.NamedNode): void => {
  if (!Lexical.isWritableIri(term.value)) {
    throw new SerializeFailure(`Invalid or relative IRI ${term.key}`);
  }
};

// Plain guards rather than a `Match` here and in `formatGraph`: they run for every quad written.
const checkIris = (term: Term.Term): void => {
  if (Term.isNamedNode(term)) checkIri(term);
  else if (Term.isLiteral(term)) {
    if (!Lexical.isWritableLanguage(term)) {
      throw new SerializeFailure(`Invalid language tag or direction in ${term.key}`);
    }
    checkIri(term.datatype);
  } else if (Term.isTriple(term)) {
    checkIris(term.subject);
    checkIris(term.predicate);
    checkIris(term.object);
  }
};

const formatGraph = (quad: Term.Quad, syntax: Syntax, triple: string): string => {
  const { graph } = quad;
  if (Term.isDefaultGraph(graph)) return `${triple} .\n`;
  if (!Term.isResource(graph)) throw new SerializeFailure(`Invalid graph term in ${quad.key}`);
  if (!syntax.quads) {
    throw new SerializeFailure(
      `${syntax.name} cannot represent quads in named graphs: ${quad.key}`,
    );
  }
  // An IRI or blank node always has an N-Triples form
  return `${triple} ${Option.getOrElse(Lexical.formatTerm(graph), () => '')} .\n`;
};

/**
 * A valid IRI, blank node or literal as written, or `''` for any other term.
 * It checks and formats in one step, and builds no term key to keep.
 */
const formatValid = (term: Term.Term): string => {
  if (Term.isNamedNode(term)) return Lexical.isWritableIri(term.value) ? `<${term.value}>` : '';
  if (Term.isBlankNode(term)) return `_:${Lexical.blankNodeLabel(term.value)}`;
  return Term.isLiteral(term) &&
    Lexical.isWritableLanguage(term) &&
    (term.datatype.value === Term.XSD_STRING || Lexical.isWritableIri(term.datatype.value))
    ? Lexical.formatLiteral(term)
    : '';
};

/** A predicate as written, or `''` if it can't be. */
const formatPredicate = (term: Term.Term): string =>
  Term.isNamedNode(term) ? formatValid(term) : '';

/** Formats the quads of one document, remembering the subject and predicates written last. */
const quadFormatter = (syntax: Syntax): ((quad: Term.Quad) => string) => {
  // Statements arrive grouped, and parsers share their nodes
  let lastSubject: Term.Term = Term.defaultGraph;
  let subject = '';
  const predicates = new Map<string, string>();
  return (quad) => {
    if (quad.subject !== lastSubject) {
      lastSubject = quad.subject;
      subject = formatValid(lastSubject);
    }
    let predicate = predicates.get(quad.predicate.value);
    if (predicate === undefined || !Term.isNamedNode(quad.predicate)) {
      predicate = formatPredicate(quad.predicate);
      if (predicate !== '') predicates.set(quad.predicate.value, predicate);
    }
    const object = formatValid(quad.object);
    if (subject !== '' && predicate !== '' && object !== '') {
      if (Term.isDefaultGraph(quad.graph)) return `${subject} ${predicate} ${object} .\n`;
      const graph = syntax.quads && Term.isResource(quad.graph) ? formatValid(quad.graph) : '';
      if (graph !== '') return `${subject} ${predicate} ${object} ${graph} .\n`;
    }
    return formatChecked(syntax, quad);
  };
};

/** Formats a quad with a triple term, or fails saying what can't be written. */
const formatChecked = (syntax: Syntax, quad: Term.Quad): string => {
  checkIris(quad.subject);
  checkIris(quad.predicate);
  checkIris(quad.object);
  checkIris(quad.graph);
  if (Term.isTriple(quad.subject)) {
    throw new SerializeFailure(
      `Triple terms are not allowed in the subject position in ${syntax.name}: ${quad.key}`,
    );
  }
  const firstOption = Lexical.formatTerm(quad.subject);
  const secondOption = Lexical.formatTerm(quad.object);
  if (
    Option.isNone(firstOption) ||
    Option.isNone(secondOption) ||
    !Term.isNamedNode(quad.predicate)
  ) {
    throw new SerializeFailure(`Cannot serialise non-ground quad ${quad.key}`);
  }
  const triple = `${firstOption.value} ${quad.predicate.key} ${secondOption.value}`;
  return formatGraph(quad, syntax, triple);
};

const formatAll = (syntax: Syntax, quads: Iterable<Term.Quad>): string => {
  const format = quadFormatter(syntax);
  return Iterable.reduce(quads, '', (out, quad) => out + format(quad));
};

const toSerializeError =
  (syntax: Syntax) =>
  (cause: unknown): Serialization.RdfSerializeError =>
    new Serialization.RdfSerializeError({
      format: syntax.name,
      message: Predicate.isError(cause) ? cause.message : String(cause),
    });

/** @internal */
export const serialize = (
  syntax: Syntax,
  quads: Iterable<Term.Quad>,
  options?: SerializeOptions,
): Effect.Effect<string, Serialization.RdfSerializeError> =>
  Effect.try({
    try: () =>
      formatAll(syntax, options?.sort === true ? Array.sort(quads, Term.compareQuads) : quads),
    catch: toSerializeError(syntax),
  }).pipe(Serialization.withSerializeSpan(syntax.trace));

/**
 * The lines of a document, one for each quad.
 *
 * @internal
 */
export const lines = (
  syntax: Syntax,
  quads: ReadonlyArray<Term.Quad>,
): Effect.Effect<ReadonlyArray<string>, Serialization.RdfSerializeError> =>
  Effect.try({
    try: () => {
      const format = quadFormatter(syntax);
      return quads.map((quad) => format(quad));
    },
    catch: toSerializeError(syntax),
  });

/** @internal */
export const serializeStream =
  (syntax: Syntax) =>
  <E, R>(
    quads: Stream.Stream<Term.Quad, E, R>,
    _options?: SerializeOptions,
  ): Stream.Stream<string, Serialization.RdfSerializeError | E, R> =>
    quads.pipe(
      Stream.chunks,
      Stream.mapEffect((chunk) =>
        Effect.try({
          try: () => formatAll(syntax, chunk),
          catch: toSerializeError(syntax),
        }),
      ),
      Serialization.withStreamSpan(syntax.trace, 'serializeStream'),
    );

/** @internal */
export const formatStatement = (syntax: Syntax, quad: Term.Quad): string =>
  quadFormatter(syntax)(quad);

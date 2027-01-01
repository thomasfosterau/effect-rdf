/**
 * Lexical rules shared by the N-Triples family of RDF syntaxes (N-Triples,
 * N-Quads, Turtle and TriG): character classes, escape decoding, language
 * tags with base direction, and canonical term formatting.
 *
 * These are low-level, pure helpers; most users want the `NTriples` and
 * `NQuads` modules instead.
 *
 * @since 0.1.0
 */
import { isLangTag } from '../LanguageTag.ts';
import * as Term from '../Term.ts';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDF_LANG_STRING = `${RDF}langString`;
const RDF_DIR_LANG_STRING = `${RDF}dirLangString`;
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';

/**
 * `PN_CHARS_BASE` from the Turtle / N-Triples grammars.
 *
 * @since 0.1.0
 * @category character classes
 */
export const isPnCharsBase = (code: number): boolean =>
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x61 && code <= 0x7a) ||
  (code >= 0xc0 && code <= 0xd6) ||
  (code >= 0xd8 && code <= 0xf6) ||
  (code >= 0xf8 && code <= 0x2ff) ||
  (code >= 0x370 && code <= 0x37d) ||
  (code >= 0x37f && code <= 0x1fff) ||
  (code >= 0x200c && code <= 0x200d) ||
  (code >= 0x2070 && code <= 0x218f) ||
  (code >= 0x2c00 && code <= 0x2fef) ||
  (code >= 0x3001 && code <= 0xd7ff) ||
  (code >= 0xf900 && code <= 0xfdcf) ||
  (code >= 0xfdf0 && code <= 0xfffd) ||
  (code >= 0x10000 && code <= 0xeffff);

/**
 * `PN_CHARS_U`: `PN_CHARS_BASE` or `_`.
 *
 * @since 0.1.0
 * @category character classes
 */
export const isPnCharsU = (code: number): boolean => code === 0x5f || isPnCharsBase(code);

/**
 * `PN_CHARS`: `PN_CHARS_U`, `-`, digits, `·` and combining marks.
 *
 * @since 0.1.0
 * @category character classes
 */
export const isPnChars = (code: number): boolean =>
  isPnCharsU(code) ||
  code === 0x2d ||
  (code >= 0x30 && code <= 0x39) ||
  code === 0xb7 ||
  (code >= 0x300 && code <= 0x36f) ||
  (code >= 0x203f && code <= 0x2040);

/**
 * Whether a code point is an ASCII digit.
 *
 * @since 0.1.0
 * @category character classes
 */
export const isDigit = (code: number): boolean => code >= 0x30 && code <= 0x39;

/**
 * Whether a code point is an ASCII hexadecimal digit.
 *
 * @since 0.1.0
 * @category character classes
 */
export const isHex = (code: number): boolean =>
  (code >= 0x30 && code <= 0x39) ||
  (code >= 0x41 && code <= 0x46) ||
  (code >= 0x61 && code <= 0x66);

/**
 * Whether a code point may appear unescaped inside an `IRIREF`
 * (`[^#x00-#x20<>"{}|^`\]`).
 *
 * @since 0.1.0
 * @category character classes
 */
export const isIriChar = (code: number): boolean =>
  code > 0x20 &&
  code !== 0x3c && // <
  code !== 0x3e && // >
  code !== 0x22 && // "
  code !== 0x7b && // {
  code !== 0x7d && // }
  code !== 0x7c && // |
  code !== 0x5e && // ^
  code !== 0x60 && // `
  code !== 0x5c; // \

// Hoisted: a regex literal makes a new `RegExp` each time it is evaluated, and this runs per IRI.
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
// A scheme, then only characters `isIriChar` accepts (those `Term.escapeIri` leaves as they are)
const WRITABLE_IRI = /^[A-Za-z][A-Za-z0-9+.-]*:[^\u0000- <>"{}|^`\\]*$/;

/**
 * Whether a string is an absolute IRI reference (starts with a scheme).
 *
 * @since 0.1.0
 * @category validation
 */
export const isAbsoluteIri = (iri: string): boolean => SCHEME.test(iri);

/**
 * Whether an IRI can be written as an N-Triples / Turtle `IRIREF`: it is
 * absolute and contains no characters that would need escaping.
 *
 * @since 0.1.0
 * @category validation
 */
export const isWritableIri = (iri: string): boolean => WRITABLE_IRI.test(iri);

/** The code point of a one-code-point string (as `Array.from` splits a string). */
const codePointOf = (ch: string): number => ch.codePointAt(0) ?? 0;

/** A label of ASCII characters only, as nearly all are: no code point needs looking up. */
const ASCII_LABEL = /^[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_-])?$/;

const HEX_DIGITS = /^[0-9A-Fa-f]*$/;

/**
 * Whether a string is a valid `BLANK_NODE_LABEL` (without the `_:`).
 *
 * @since 0.1.0
 * @category validation
 */
export const isBlankNodeLabel = (label: string): boolean => {
  if (ASCII_LABEL.test(label)) return true;
  if (label === '') return false;
  const codePoints = Array.from(label, codePointOf);
  return (
    codePoints.every((codePoint, index) =>
      index === 0
        ? isPnCharsU(codePoint) || isDigit(codePoint)
        : isPnChars(codePoint) || codePoint === 0x2e,
    ) && codePoints.at(-1) !== 0x2e
  );
};

/**
 * The result of decoding a numeric escape: the code point or an error
 * message.
 *
 * @since 0.1.0
 * @category escapes
 */
export type DecodedEscape =
  | { readonly _tag: 'Ok'; readonly value: string; readonly length: number }
  | { readonly _tag: 'Error'; readonly message: string };

/**
 * Decodes a `UCHAR` (`\uXXXX` or `\UXXXXXXXX`) starting at `index`, which
 * must point at the backslash. Surrogate code points and values beyond
 * U+10FFFF are rejected.
 *
 * @since 0.1.0
 * @category escapes
 */
export const decodeUchar = (input: string, index: number): DecodedEscape => {
  const kind = input.charCodeAt(index + 1);
  const digits = kind === 0x75 ? 4 : kind === 0x55 ? 8 : 0;
  if (digits === 0) return { _tag: 'Error', message: 'Invalid escape sequence' };
  const hex = input.slice(index + 2, index + 2 + digits);
  if (hex.length !== digits || !HEX_DIGITS.test(hex)) {
    return { _tag: 'Error', message: 'Invalid numeric escape sequence' };
  }
  const value = parseInt(hex, 16);
  if (value > 0x10ffff) {
    return { _tag: 'Error', message: 'Numeric escape is beyond U+10FFFF' };
  }
  if (value >= 0xd800 && value <= 0xdfff) {
    return { _tag: 'Error', message: 'Numeric escape encodes a surrogate code point' };
  }
  return { _tag: 'Ok', value: String.fromCodePoint(value), length: digits + 2 };
};

// Built once: `decodeEchar` runs for every backslash escape a lexer reads.
const echar = Match.type<number>().pipe(
  Match.when(0x74, () => '\t'),
  Match.when(0x62, () => '\b'),
  Match.when(0x6e, () => '\n'),
  Match.when(0x72, () => '\r'),
  Match.when(0x66, () => '\f'),
  Match.when(0x22, () => '"'),
  Match.when(0x27, () => "'"),
  Match.when(0x5c, () => '\\'),
  Match.option,
);

/**
 * Decodes the string-escape (`ECHAR`) character following a backslash, if
 * it is one of `t b n r f " ' \`.
 *
 * @since 0.1.0
 * @category escapes
 */
export const decodeEchar = (code: number): Option.Option<string> => echar(code);

/**
 * A language tag with an optional base direction.
 *
 * @since 0.1.0
 * @category models
 */
export interface LanguageTag {
  readonly language: string;
  readonly direction?: Term.Direction;
}

const LANG_DIR = /^([a-zA-Z]{1,8}(?:-[a-zA-Z0-9]{1,8})*)(?:--([a-zA-Z]+))?$/;

/**
 * Parses the text of a `LANG_DIR` token (without the leading `@`). Returns
 * `None` when the tag or direction is invalid; directions must be
 * `ltr` or `rtl`.
 *
 * @since 0.1.0
 * @category validation
 */
export const parseLanguageTag = (text: string): Option.Option<LanguageTag> => {
  const match = LANG_DIR.exec(text);
  if (match === null) return Option.none();
  const language = match[1] ?? '';
  const direction = match[2];
  if (direction === undefined) return Option.some({ language });
  return direction === 'ltr' || direction === 'rtl'
    ? Option.some({ language, direction })
    : Option.none();
};

/**
 * Builds a literal from a lexical form and an optional language tag or
 * datatype, rejecting the language-string datatypes used without a tag.
 * Returns an error message on failure.
 *
 * @since 0.1.0
 * @category constructors
 */
export const makeLiteral = (
  value: string,
  annotation?: LanguageTag | Term.NamedNode,
): Term.Literal | string => {
  if (annotation === undefined) return Term.literal(value);
  if (Term.isNamedNode(annotation)) {
    if (annotation.value === RDF_LANG_STRING || annotation.value === RDF_DIR_LANG_STRING) {
      return `The datatype ${annotation.key} requires a language tag`;
    }
    return new Term.Literal(value, annotation);
  }
  return Term.literal(value, annotation);
};

/**
 * Whether a literal's language tag and direction can be written after `@`
 * (`LANG_DIR`): a tag matching `LANGTAG` and a direction of `ltr` or `rtl`.
 * True for a literal without a tag. A writer refuses any other literal, which
 * could otherwise end the statement early and inject more.
 *
 * @since 0.6.0
 * @category validation
 */
export const isWritableLanguage = (literal: Term.Literal): boolean =>
  literal.language === '' ||
  (isLangTag(literal.language) &&
    Option.match(literal.direction, {
      onNone: () => true,
      onSome: (dir) => dir === 'ltr' || dir === 'rtl',
    }));

/**
 * Whether a string is a SPARQL `VARNAME`, the name after `?` or `$`.
 *
 * @since 0.6.0
 * @category validation
 */
export const isVarName = (name: string): boolean => {
  const chars = Array.from(name, codePointOf);
  return (
    name !== '' &&
    chars.every((char, index) =>
      index === 0
        ? isPnCharsU(char) || isDigit(char)
        : isPnCharsU(char) ||
          isDigit(char) ||
          char === 0xb7 ||
          (char >= 0x300 && char <= 0x36f) ||
          char === 0x203f ||
          char === 0x2040,
    )
  );
};

// -----------------------------------------------------------------------------
// Canonical formatting
// -----------------------------------------------------------------------------

/**
 * Encodes an arbitrary blank node label as a valid N-Triples label. Valid
 * labels that don't start with `x_` are returned unchanged; the rest become
 * `x_` followed by the label with `_<hex>_` escapes, so distinct labels always
 * get distinct encodings.
 *
 * @since 0.1.0
 * @category formatting
 */
export const blankNodeLabel = (label: string): string => {
  if (isBlankNodeLabel(label) && !label.startsWith('x_')) return label;
  return `x_${Array.from(label, (ch) => {
    const codePointOfValue = codePointOf(ch);
    return isPnCharsBase(codePointOfValue) || isDigit(codePointOfValue)
      ? ch
      : `_${codePointOfValue.toString(16)}_`;
  }).join('')}`;
};

/**
 * Formats an IRI as a canonical `IRIREF`.
 *
 * @since 0.1.0
 * @category formatting
 */
export const formatIri = (iri: string): string => `<${Term.escapeIri(iri)}>`;

/**
 * Formats a literal in canonical N-Triples form: canonical string escapes,
 * lower-case language tags, and no datatype for `xsd:string`.
 *
 * @since 0.1.0
 * @category formatting
 */
export const formatLiteral = (literal: Term.Literal): string => {
  const lexical = `"${Term.escapeString(literal.value)}"`;
  if (literal.language !== '') {
    const language = literal.language.toLowerCase();
    return Option.isNone(literal.direction)
      ? `${lexical}@${language}`
      : `${lexical}@${language}--${literal.direction.value}`;
  }
  if (literal.datatype.value === XSD_STRING) return lexical;
  return `${lexical}^^${formatIri(literal.datatype.value)}`;
};

/**
 * Formats a ground term (IRI, blank node, literal or triple term) in
 * canonical N-Triples form. Returns `None` for variables and the
 * default graph, which have no N-Triples representation.
 *
 * @since 0.1.0
 * @category formatting
 */
export const formatTerm = (term: Term.Term): Option.Option<string> => {
  // Plain guards rather than a `Match`: this runs for every term a serializer writes.
  // `NamedNode.key` is `formatIri(value)`, computed once per term.
  if (Term.isNamedNode(term)) return Option.some(term.key);
  if (Term.isBlankNode(term)) return Option.some(`_:${blankNodeLabel(term.value)}`);
  if (Term.isLiteral(term)) return Option.some(formatLiteral(term));
  if (!Term.isTriple(term)) return Option.none();
  return Option.zipWith(
    formatTerm(term.subject),
    formatTerm(term.object),
    (text, output) => `<<( ${text} ${formatIri(term.predicate.value)} ${output} )>>`,
  );
};

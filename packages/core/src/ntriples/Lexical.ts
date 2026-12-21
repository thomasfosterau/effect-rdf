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
export const isPnCharsBase = (c: number): boolean =>
  (c >= 0x41 && c <= 0x5a) ||
  (c >= 0x61 && c <= 0x7a) ||
  (c >= 0xc0 && c <= 0xd6) ||
  (c >= 0xd8 && c <= 0xf6) ||
  (c >= 0xf8 && c <= 0x2ff) ||
  (c >= 0x370 && c <= 0x37d) ||
  (c >= 0x37f && c <= 0x1fff) ||
  (c >= 0x200c && c <= 0x200d) ||
  (c >= 0x2070 && c <= 0x218f) ||
  (c >= 0x2c00 && c <= 0x2fef) ||
  (c >= 0x3001 && c <= 0xd7ff) ||
  (c >= 0xf900 && c <= 0xfdcf) ||
  (c >= 0xfdf0 && c <= 0xfffd) ||
  (c >= 0x10000 && c <= 0xeffff);

/**
 * `PN_CHARS_U`: `PN_CHARS_BASE` or `_`.
 *
 * @since 0.1.0
 * @category character classes
 */
export const isPnCharsU = (c: number): boolean => c === 0x5f || isPnCharsBase(c);

/**
 * `PN_CHARS`: `PN_CHARS_U`, `-`, digits, `·` and combining marks.
 *
 * @since 0.1.0
 * @category character classes
 */
export const isPnChars = (c: number): boolean =>
  isPnCharsU(c) ||
  c === 0x2d ||
  (c >= 0x30 && c <= 0x39) ||
  c === 0xb7 ||
  (c >= 0x300 && c <= 0x36f) ||
  (c >= 0x203f && c <= 0x2040);

/**
 * Whether a code point is an ASCII digit.
 *
 * @since 0.1.0
 * @category character classes
 */
export const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;

/**
 * Whether a code point is an ASCII hexadecimal digit.
 *
 * @since 0.1.0
 * @category character classes
 */
export const isHex = (c: number): boolean =>
  (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);

/**
 * Whether a code point may appear unescaped inside an `IRIREF`
 * (`[^#x00-#x20<>"{}|^`\]`).
 *
 * @since 0.1.0
 * @category character classes
 */
export const isIriChar = (c: number): boolean =>
  c > 0x20 &&
  c !== 0x3c && // <
  c !== 0x3e && // >
  c !== 0x22 && // "
  c !== 0x7b && // {
  c !== 0x7d && // }
  c !== 0x7c && // |
  c !== 0x5e && // ^
  c !== 0x60 && // `
  c !== 0x5c; // \

// Hoisted: a regex literal makes a new `RegExp` each time it is evaluated, and this runs per IRI.
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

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
export const isWritableIri = (iri: string): boolean =>
  // `escapeIri` changes exactly the characters `isIriChar` rejects
  isAbsoluteIri(iri) && Term.escapeIri(iri) === iri;

/** The code point of a one-code-point string (as `Array.from` splits a string). */
const codePointOf = (ch: string): number => ch.codePointAt(0) ?? 0;

const HEX_DIGITS = /^[0-9A-Fa-f]*$/;

/**
 * Whether a string is a valid `BLANK_NODE_LABEL` (without the `_:`).
 *
 * @since 0.1.0
 * @category validation
 */
export const isBlankNodeLabel = (label: string): boolean => {
  if (label === '') return false;
  const codePoints = Array.from(label, codePointOf);
  return (
    codePoints.every((c, i) =>
      i === 0 ? isPnCharsU(c) || isDigit(c) : isPnChars(c) || c === 0x2e,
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
export const decodeEchar = (c: number): Option.Option<string> => echar(c);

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
  const m = LANG_DIR.exec(text);
  if (m === null) return Option.none();
  const language = m[1] ?? '';
  const direction = m[2];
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
    chars.every((c, i) =>
      i === 0
        ? isPnCharsU(c) || isDigit(c)
        : isPnCharsU(c) ||
          isDigit(c) ||
          c === 0xb7 ||
          (c >= 0x300 && c <= 0x36f) ||
          c === 0x203f ||
          c === 0x2040,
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
    const c = codePointOf(ch);
    return isPnCharsBase(c) || isDigit(c) ? ch : `_${c.toString(16)}_`;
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

// Built once: `formatTerm` runs for every term a serializer writes.
const formatTermMatch = Match.type<Term.Term>().pipe(
  // `NamedNode.key` is `formatIri(value)`, computed once per term.
  Match.tag('NamedNode', (term) => Option.some(term.key)),
  Match.tag('BlankNode', (term) => Option.some(`_:${blankNodeLabel(term.value)}`)),
  Match.tag('Literal', (term) => Option.some(formatLiteral(term))),
  Match.tag('Triple', (term) =>
    Option.zipWith(
      formatTerm(term.subject),
      formatTerm(term.object),
      (s, o) => `<<( ${s} ${formatIri(term.predicate.value)} ${o} )>>`,
    ),
  ),
  Match.orElse(() => Option.none<string>()),
);

/**
 * Formats a ground term (IRI, blank node, literal or triple term) in
 * canonical N-Triples form. Returns `None` for variables and the
 * default graph, which have no N-Triples representation.
 *
 * @since 0.1.0
 * @category formatting
 */
export const formatTerm = (term: Term.Term): Option.Option<string> => formatTermMatch(term);

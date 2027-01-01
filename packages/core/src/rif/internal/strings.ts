/**
 * The string functions of RIF that SPARQL doesn't have.
 *
 * @internal
 */
import * as Array from 'effect/Array';

const utf8 = new TextEncoder();

/** `text` with the UTF-8 bytes of the characters that `isKept` refuses written as `%XX`. */
const percentEncoded = (text: string, isKept: RegExp): string =>
  Array.fromIterable(text)
    .map((character) =>
      isKept.test(character)
        ? character
        : Array.fromIterable(utf8.encode(character))
            .map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`)
            .join(''),
    )
    .join('');

/**
 * `fn:iri-to-uri`.
 *
 * @internal
 */
export const iriToUri = (text: string): string => percentEncoded(text, /^[!#-;=?-[\]_a-z~]$/);

/**
 * `fn:escape-html-uri`.
 *
 * @internal
 */
export const escapeHtmlUri = (text: string): string => percentEncoded(text, /^[ -~]$/);

/**
 * Extended filtering of a language tag by a language range (RFC 4647, section
 * 3.3.2): `de-*-DE` matches `de-Latn-DE`.
 *
 * @internal
 */
export const matchesLanguageRange = (tag: string, range: string): boolean => {
  if (tag === '') return false;
  const [language = '', ...subtags] = tag.toLowerCase().split('-');
  const [first = '', ...wanted] = range.toLowerCase().split('-');
  if (first !== '*' && first !== language) return false;
  let at = 0;
  return wanted
    .filter((subtag) => subtag !== '*')
    .every((subtag) => {
      // A singleton, as `x` in `de-x-DE`, starts what no range reaches past.
      while (at < subtags.length && subtags[at] !== subtag && subtags[at]?.length !== 1) at++;
      return subtags[at++] === subtag;
    });
};

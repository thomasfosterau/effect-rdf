/**
 * Helpers for the W3C JSON-LD conformance tests: a minimal N-Quads reader,
 * JSON-LD object comparison and a file-backed document loader.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as Term from '@thomasfosterau/effect-rdf/Term';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as DocumentLoader from '../../src/jsonld/DocumentLoader.ts';
import * as JsonLdError from '../../src/jsonld/JsonLdError.ts';
import type { Json } from '../../src/jsonld/internal/util.ts';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';

export type { Json };

export const SUITES =
  process.env['RDF_TEST_SUITES'] ?? path.resolve(import.meta.dirname, '../../../../.test-suites');

// -----------------------------------------------------------------------------
// JSON text
// -----------------------------------------------------------------------------

const JsonText = Schema.fromJsonString(Schema.Unknown);
const decodeJsonText = Schema.decodeUnknownSync(JsonText);

/** Parses JSON text (`JSON.parse` semantics); throws on invalid JSON. */
export const parseJsonText = (text: string): Json => decodeJsonText(text);

/** Renders a value as JSON text (`JSON.stringify` semantics). */
export const toJsonText = (value: Json, space?: number): string =>
  Result.getOrElse(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space }))(value),
    () => String(value),
  );

// -----------------------------------------------------------------------------
// N-Quads
// -----------------------------------------------------------------------------

const echar: (c: string) => string = Match.type<string>().pipe(
  Match.when('t', () => '\t'),
  Match.when('n', () => '\n'),
  Match.when('r', () => '\r'),
  Match.when('b', () => '\b'),
  Match.when('f', () => '\f'),
  Match.orElse((character) => character),
);

const unescape = (text: string): string =>
  text.replace(
    /\\(?:u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|(.))/g,
    (_, firstInput, secondInput, current) => {
      if (firstInput !== undefined) return String.fromCodePoint(parseInt(firstInput, 16));
      if (secondInput !== undefined) return String.fromCodePoint(parseInt(secondInput, 16));
      return echar(current);
    },
  );

const TERM =
  /\s*(?:<([^>]*)>|_:([^\s.]+(?:\.[^\s.]+)*)|"((?:[^"\\]|\\.)*)"(?:@([a-zA-Z]+(?:-[a-zA-Z0-9]+)*)|\^\^<([^>]*)>)?)/gy;

class BadNQuadsLine extends Schema.TaggedError<BadNQuadsLine, { readonly brand: unique symbol }>()(
  'BadNQuadsLine',
  {
    message: Schema.String,
  },
) {}

const termOf = (match: RegExpMatchArray): Term.Term => {
  if (match[1] !== undefined) return Term.namedNode(unescape(match[1]));
  if (match[2] !== undefined) return Term.blankNode(match[2]);
  const value = unescape(match[3] ?? '');
  if (match[4] !== undefined) return Term.literal(value, match[4]);
  if (match[5] !== undefined) return Term.literal(value, Term.namedNode(unescape(match[5])));
  return Term.literal(value);
};

export const parseNQuads = (text: string): Array<Term.Quad> =>
  text.split(/\r?\n/).flatMap((raw) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return [];
    // `TERM` is sticky and global: its matches are the terms that follow one another from the
    // start of the line.
    const matches = Array.from(line.matchAll(TERM));
    const rest = line.slice(matches.reduce((total, match) => total + match[0].length, 0));
    const bad = new BadNQuadsLine({ message: `Bad N-Quads line: ${line}` });
    if (rest.trim() !== '.') throw bad;
    const [firstTerm, secondTerm, thirdTerm, fourthTerm] = matches.map(termOf);
    if (
      !Term.isSubject(firstTerm) ||
      !Term.isNamedNode(secondTerm) ||
      !Term.isObject(thirdTerm) ||
      (fourthTerm !== undefined && !Term.isGraph(fourthTerm))
    ) {
      throw bad;
    }
    return [Term.quad(firstTerm, secondTerm, thirdTerm, fourthTerm ?? Term.defaultGraph)];
  });

// -----------------------------------------------------------------------------
// JSON-LD object comparison
// -----------------------------------------------------------------------------

export const jsonLdEqual = (first: Json, second: Json, key?: string): boolean => {
  if (first === second) return true;
  if (Array.isArray(first)) {
    if (!Array.isArray(second) || first.length !== second.length) return false;
    if (key === '@list') return first.every((item, index) => jsonLdEqual(item, second[index]));
    // Each item of `a` matches the first item of `b` not matched yet.
    const used = Array.from({ length: second.length }, () => false);
    return first.every((item) => {
      const index = second.findIndex(
        (other, innerIndex) => !used[innerIndex] && jsonLdEqual(item, other, key),
      );
      if (index === -1) return false;
      used[index] = true;
      return true;
    });
  }
  if (Predicate.isObject(first)) {
    if (!Predicate.isObject(second)) return false;
    const ka = Record.keys(first);
    if (ka.length !== Record.keys(second).length) return false;
    return ka.every((text) => {
      if (!(text in second)) return false;
      const va = first[text];
      const vb = second[text];
      if (text === '@language' && Predicate.isString(va) && Predicate.isString(vb)) {
        return va.toLowerCase() === vb.toLowerCase();
      }
      return jsonLdEqual(va, vb, text);
    });
  }
  return false;
};

// -----------------------------------------------------------------------------
// Document loader backed by the test-suite files
// -----------------------------------------------------------------------------

/** A manifest option as the API takes it: `base` is an `Option` (`null`: no base IRI). */
export const optionValue = (key: string, value: Json): Json =>
  key === 'base' && (value === null || Predicate.isString(value))
    ? Option.fromNullOr(value)
    : value;

export interface RemoteOptions {
  readonly contentType?: string;
  readonly httpLink?: string | ReadonlyArray<string>;
  readonly redirectTo?: string;
  readonly httpStatus?: number;
}

const contentTypeFor = (file: string): string => {
  if (file.endsWith('.jsonld')) return 'application/ld+json';
  if (file.endsWith('.json')) return 'application/json';
  if (file.endsWith('.html')) return 'text/html';
  return 'application/octet-stream';
};

export const makeLoader = (
  baseUrl: string,
  dir: string,
  input?: { readonly url: string; readonly options: RemoteOptions },
): DocumentLoader.Loader =>
  DocumentLoader.fromFetch((url) =>
    Effect.suspend(() => {
      const hash = url.indexOf('#');
      const bare = hash === -1 ? url : url.slice(0, hash);
      const fragment = hash === -1 ? '' : url.slice(hash);
      // The test's own input is served with the test's HTTP options.
      const options: RemoteOptions = input !== undefined && bare === input.url ? input.options : {};
      const finalUrl =
        options.redirectTo !== undefined ? new URL(options.redirectTo, baseUrl).href : bare;
      if (!finalUrl.startsWith(baseUrl)) {
        return Effect.fail(JsonLdError.make('loading document failed', url));
      }
      const file = path.join(dir, finalUrl.slice(baseUrl.length));
      if (!fs.existsSync(file)) {
        return Effect.fail(JsonLdError.make('loading document failed', `${url} (404)`));
      }
      return Effect.succeed({
        url: finalUrl + fragment,
        status: 200,
        contentType: options.contentType ?? contentTypeFor(file),
        ...(options.httpLink !== undefined && { link: options.httpLink }),
        body: fs.readFileSync(file, 'utf8'),
      });
    }),
  );

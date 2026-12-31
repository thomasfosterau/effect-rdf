/**
 * URL helpers: resolution, RFC 3986 syntax- and scheme-based normalization
 * (Tabular Data Model §URL Normalization) and the percent-encoding of column
 * names derived from titles.
 *
 * @internal
 */
import { Iri } from '../../index.ts';

/**
 * Resolves a reference against a base URL.
 *
 * @internal
 */
export const resolve = (reference: string, base: string): string => Iri.resolve(reference, base);

const URL_RE = /^([A-Za-z][A-Za-z0-9+.-]*):(?:\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/;
const UNRESERVED = /[A-Za-z0-9\-._~]/;

const normalizePercent = (text: string): string =>
  text.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => {
    const charCode = String.fromCharCode(Number.parseInt(hex, 16));
    return UNRESERVED.test(charCode) ? charCode : `%${hex.toUpperCase()}`;
  });

const isDefaultPort = (scheme: string, port: string): boolean =>
  (scheme === 'http' && port === '80') || (scheme === 'https' && port === '443');

const normalizeAuthority = (authority: string, scheme: string): string => {
  const at = authority.lastIndexOf('@');
  const userinfo = at === -1 ? '' : authority.slice(0, at + 1);
  const hostPort = (at === -1 ? authority : authority.slice(at + 1)).toLowerCase();
  const match = /^(.*?)(?::(\d*))?$/.exec(hostPort);
  const host = match?.[1] ?? hostPort;
  const port = match?.[2];
  const keep = port !== undefined && port !== '' && !isDefaultPort(scheme, port);
  return `${userinfo}${host}${keep ? `:${port}` : ''}`;
};

/**
 * Normalizes a URL for comparison: lower-case scheme and host, upper-case
 * percent-encodings, decoded unreserved characters, no dot segments, no
 * default HTTP(S) port and a `/` path for an HTTP(S) URL with an authority.
 *
 * @internal
 */
export const normalize = (url: string): string => {
  const match = URL_RE.exec(url);
  if (match === null) return url;
  const scheme = (match[1] ?? '').toLowerCase();
  const authority = match[2];
  const rawPath = normalizePercent(match[3] ?? '');
  const path = Iri.removeDotSegments(rawPath);
  const query = match[4] === undefined ? '' : normalizePercent(match[4]);
  const fragment = match[5] === undefined ? '' : normalizePercent(match[5]);
  if (authority === undefined) return `${scheme}:${path}${query}${fragment}`;
  const currentPath = path === '' && (scheme === 'http' || scheme === 'https') ? '/' : path;
  return `${scheme}://${normalizeAuthority(authority, scheme)}${currentPath}${query}${fragment}`;
};

/**
 * Percent-encodes every character of a title that cannot appear in a URI
 * template variable name (anything but `A-Z`, `a-z`, `0-9`, `_` and `.`),
 * for a column name derived from it.
 *
 * @internal
 */
export const encodeName = (title: string): string =>
  encodeURIComponent(title).replace(
    /[!'()*~-]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/**
 * Percent-decodes a column name (`_name` and JSON property names).
 *
 * @internal
 */
export const decodeName = (name: string): string =>
  name.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    const bytes = run.match(/%([0-9A-Fa-f]{2})/g) ?? [];
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(
      Uint8Array.from(bytes, (right) => Number.parseInt(right.slice(1), 16)),
    );
    return decoded;
  });

/**
 * Removes the fragment from a URL.
 *
 * @internal
 */
export const withoutFragment = (url: string): string => Iri.withoutFragment(url);

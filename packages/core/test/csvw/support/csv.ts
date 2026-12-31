/**
 * TEST SUPPORT ONLY — a minimal RFC 4180 record splitter standing in for
 * `@thomasfosterau/effect-csv` (unpublished) so the conformance suite can feed
 * `effect-rdf/csvw` already-parsed tables. It honours the dialect fields the W3C
 * tests use (`encoding`, `delimiter`, `quoteChar`, `doubleQuote`,
 * `lineTerminators`) and returns every record, untrimmed; the row-level
 * flags (skipped rows, header rows, comments, trimming) are applied by
 * `Table.read`.
 */
import * as Array from 'effect/Array';
import * as Order from 'effect/Order';
import type { Metadata } from '@thomasfosterau/effect-rdf/csvw';

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface State {
  readonly rows: Array<ReadonlyArray<string>>;
  readonly row: Array<string>;
  readonly cell: string;
  /** Whether anything has been read since the last record ended. */
  readonly open: boolean;
}

/** Decodes bytes with the dialect's encoding, dropping a byte order mark. */
export const decode = (bytes: Uint8Array, encoding: string): string =>
  new TextDecoder(encoding).decode(bytes);

/** Splits CSV text into records of cell strings. */
export const parse = (
  text: string,
  dialect: Metadata.Dialect,
): ReadonlyArray<ReadonlyArray<string>> => {
  const quoteChar = dialect.quoteChar;
  const terminators = Array.sort(
    dialect.lineTerminators,
    Order.mapInput(Order.Number, (target: string) => -target.length),
  );
  const alternatives = [
    ...(quoteChar === null
      ? []
      : [
          dialect.isDoubleQuoted
            ? `${escape(quoteChar)}(?:[^${escape(quoteChar)}]|${escape(quoteChar)}${escape(quoteChar)})*${escape(quoteChar)}`
            : `${escape(quoteChar)}(?:[^${escape(quoteChar)}\\\\]|\\\\[\\s\\S])*${escape(quoteChar)}`,
        ]),
    escape(dialect.delimiter),
    ...Array.map(terminators, escape),
    `(?:(?!${Array.join([escape(dialect.delimiter), ...Array.map(terminators, escape), ...(quoteChar === null ? [] : [escape(quoteChar)])], '|')})[\\s\\S])+`,
  ];
  const tokens = globalThis.Array.from(
    text.matchAll(new RegExp(alternatives.join('|'), 'gu')),
    (match) => match[0],
  );
  const unquote = (token: string): string => {
    const body = token.slice(quoteChar?.length ?? 0, token.length - (quoteChar?.length ?? 0));
    return quoteChar === null
      ? token
      : dialect.isDoubleQuoted
        ? body.split(quoteChar + quoteChar).join(quoteChar)
        : body.replace(/\\([\s\S])/g, '$1');
  };
  const start: State = { rows: [], row: [], cell: '', open: false };
  const final = Array.reduce(tokens, start, (accumulated, token) => {
    if (token === dialect.delimiter) {
      accumulated.row.push(accumulated.cell);
      return { ...accumulated, cell: '', open: true };
    }
    if (Array.contains(terminators, token)) {
      accumulated.rows.push([...accumulated.row, accumulated.cell]);
      return { rows: accumulated.rows, row: [], cell: '', open: false };
    }
    if (
      quoteChar !== null &&
      token.startsWith(quoteChar) &&
      token.length >= 2 * quoteChar.length &&
      token.endsWith(quoteChar)
    )
      return { ...accumulated, cell: accumulated.cell + unquote(token), open: true };
    return { ...accumulated, cell: accumulated.cell + token, open: true };
  });
  return final.open ? [...final.rows, [...final.row, final.cell]] : final.rows;
};

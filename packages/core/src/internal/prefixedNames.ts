/**
 * A lexer's search for prefixed names. A prefix may contain dots, so `SELECT.SELECT.…` is
 * read to the end of the run in search of a colon. A lexer that tries a name before a word
 * would do that again from every word, taking quadratic time.
 *
 * @internal
 */
import * as Parser from '@thomasfosterau/effect-parse/Parser';

/** ASCII that ends a prefix. Whether a character outside ASCII does is left to the grammar. */
const PREFIX_END = /[\0-,/:-@[-^`{-\x7F]/g;

/** The offset of the first character from `from` that ends a prefix, such as its colon. */
const prefixEnd = (input: string, from: number): number => {
  PREFIX_END.lastIndex = from;
  return PREFIX_END.exec(input)?.index ?? input.length;
};

/** ASCII a prefix cannot start with, though it may contain it. */
const NOT_FIRST = /[-.\d_]/;

const expected = ['a prefixed name'];

/** @internal */
export interface PrefixedNames {
  /** Forgets the last document. Call it before each. */
  readonly restart: () => void;
  /** `name`, a parser of prefixed names, tried only where one may start. */
  readonly search: <A, E, R>(name: Parser.Parser<A, E, R>) => Parser.Parser<A, E, R>;
}

/**
 * The state of one lexer, which must stop at the first text it cannot read. Documents are
 * lexed synchronously, so one at a time.
 *
 * @internal
 */
export const make = (): PrefixedNames => {
  // No prefixed name starts before this offset.
  let nameless = 0;
  const mayStart = Parser.make<void>((state) => {
    // SAFETY: the lexers run on string input, never bytes.
    const input = state.input;
    const first = input.charAt(state.pos);
    if (first === ':') return undefined;
    if (state.pos < nameless || NOT_FIRST.test(first)) return state.backtrack('Token', expected);
    const end = prefixEnd(input, state.pos);
    if (input.charAt(end) === ':') return undefined;
    nameless = end;
    return state.backtrack('Token', expected);
  });
  // Reached when text with a colon is still no name, as `A.A.:` is not: always backtracks.
  const noName = Parser.make<never>((state) => {
    if (state.pos >= nameless && !NOT_FIRST.test(state.input.charAt(state.pos))) {
      nameless = prefixEnd(state.input, state.pos);
    }
    return state.backtrack('Token', expected);
  });
  return {
    restart: () => {
      nameless = 0;
    },
    search: (name) => Parser.alt(Parser.preceded(mayStart, name), noName),
  };
};

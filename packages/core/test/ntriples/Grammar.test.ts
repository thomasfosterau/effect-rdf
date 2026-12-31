import { describe, expect, it } from '@effect/vitest';
import * as Compiler from '@thomasfosterau/effect-parse/Compiler';
import * as Parser from '@thomasfosterau/effect-parse/Parser';
import * as Token from '@thomasfosterau/effect-parse/Token';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import { Grammar, Lexical } from '../../src/ntriples/index.ts';

const parse = <A>(parser: Parser.Parser<A>, input: string) =>
  Result.getOrUndefined(Parser.parse(parser, input));
const fails = <A>(parser: Parser.Parser<A>, input: string) =>
  Result.isFailure(Parser.parse(parser, input));

describe('Grammar', () => {
  it('has the character classes of Lexical', () => {
    const sets: ReadonlyArray<readonly [Token.StringTokenSet, (c: number) => boolean]> = [
      [Grammar.pnCharsBase, Lexical.isPnCharsBase],
      [Grammar.pnCharsU, Lexical.isPnCharsU],
      [Grammar.pnChars, Lexical.isPnChars],
      [Grammar.digit, Lexical.isDigit],
      [Grammar.hex, Lexical.isHex],
    ];
    // Every BMP code point but the surrogates, then every 97th astral one
    const codePoints = [
      ...Array.from({ length: 0x10000 }, (_, index) => index),
      ...Array.from(
        { length: Math.floor((0x10ffff - 0x10000) / 97) + 1 },
        (_, index) => 0x10000 + index * 97,
      ),
    ].filter((code) => code < 0xd800 || code > 0xdfff);
    const mismatches = sets.flatMap(([set, predicate]) => {
      const one = Compiler.jit(Token.oneOf(set));
      return codePoints
        .filter(
          (codePoint) =>
            Result.isSuccess(Parser.parse(one, String.fromCodePoint(codePoint))) !==
            predicate(codePoint),
        )
        .map((codePoint) => `U+${codePoint.toString(16)}`);
    });
    expect(mismatches).toEqual([]);
  });

  it('reads the N-Triples terminals', () => {
    expect(parse(Grammar.iriRef, '<http://a.example/\\u0041>')).toBe('http://a.example/A');
    expect(fails(Grammar.iriRef, '<a b>')).toBe(true);
    expect(parse(Grammar.blankNodeLabel, '_:b1.x')).toBe('b1.x');
    expect(fails(Grammar.blankNodeLabel, '_:b.')).toBe(true);
    expect(parse(Grammar.langDir, '@en-GB--rtl')).toEqual({
      language: 'en-GB',
      direction: Option.some('rtl'),
    });
    expect(parse(Grammar.stringLiteralQuote, '"a\\tb\\u00e9"')).toBe('a\tbé');
    expect(fails(Grammar.stringLiteralQuote, '"a\nb"')).toBe(true);
    expect(parse(Grammar.uchar, '\\U0001F600')).toBe('😀');
    expect(parse(Grammar.echar, '\\n')).toBe('\n');
  });
});

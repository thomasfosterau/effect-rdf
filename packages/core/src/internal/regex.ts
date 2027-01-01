/**
 * A regular-expression engine for patterns that arrive in the data (SPARQL
 * `REGEX` / `REPLACE`, SHACL `sh:pattern`, ShEx `pattern`, CSVW `format`, N3
 * `string:matches`), whose running time is bounded by the pattern and the
 * input instead of by how the pattern backtracks.
 *
 * A pattern is parsed here (never handed to `new RegExp` whole) and compiled
 * to a small program. A program without back-references or lookahead runs on
 * a Pike VM: every thread of the match advances one character at a time, so a
 * search costs at most `program size × input length` steps whatever the
 * pattern (`(a+)+$` included). Back-references and lookahead cannot be matched
 * that way; a program that uses them runs on a backtracking matcher with a
 * step budget, and exhausting the budget is a reported outcome
 * ({@link EXHAUSTED}), never an unbounded search. The program itself is capped
 * ({@link MAX_INSTRUCTIONS}), so counted repetition cannot make it large.
 *
 * Two dialects share the engine. `xpath` is the XPath / XML Schema syntax
 * (`fn:matches`): `.` excludes only `\n` and `\r`; `\d`, `\w`, `\s`, `\i`,
 * `\c` and their complements have the XML Schema definitions; classes
 * subtract (`[a-z-[aeiou]]`); `\p{IsBlock}` names blocks; the flags are `s`,
 * `m`, `i`, `x` and `q`. It also accepts what the JavaScript engine it
 * replaces accepted: `\b`, `\B`, lookahead, named groups, the JavaScript
 * character escapes, and a bracket or brace that could not be anything but a
 * literal. `ecma` is the ECMAScript (Unicode-mode) syntax CSVW names.
 *
 * A single character is still tested by a JavaScript `RegExp` (a class such
 * as `[\p{L}-[a-z]]` becomes a one-character pattern), which is where the
 * Unicode tables come from; one character cannot backtrack.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import { blockOf } from './unicodeBlocks.ts';

// -----------------------------------------------------------------------------
// Program
// -----------------------------------------------------------------------------

/** The end of a match. */
const MATCH = 0;
/** One code point, `a`. */
const CHAR = 1;
/** One code point accepted by predicate `a`. */
const SET = 2;
/** Any code point. */
const ANY = 3;
/** Continue at `a`. */
const JMP = 4;
/** Continue at `a`, or failing that at `b`. */
const SPLIT = 5;
/** Record the position in slot `a`. */
const SAVE = 6;
/** An assertion of kind `a` (one of the `AT_*` constants). */
const ASSERT = 7;
/** The text group `a` matched. */
const BACKREF = 8;
/** A lookahead over the instructions up to `a`; negative when `b` is 1. */
const LOOK = 9;
/** Record the position in loop register `a`. */
const MARK = 10;
/** Fail when the position still equals loop register `a` (an empty iteration). */
const CHECK = 11;
/** Forget what groups `a` to `b` matched (a new iteration of the loop around them). */
const RESET = 12;

const AT_START = 0;
const AT_END = 1;
const AT_LINE_START = 2;
const AT_LINE_END = 3;
const AT_WORD_BOUNDARY = 4;
const NOT_AT_WORD_BOUNDARY = 5;

/** Numbers per instruction: the opcode and its two operands. */
const WIDTH = 3;

/**
 * The most instructions a compiled pattern may have. Counted repetition is
 * expanded (`a{3}` is `aaa`), so this is what bounds `(a{100}){100}`.
 *
 * @internal
 */
export const MAX_INSTRUCTIONS = 10_000;

/** How deeply groups may nest (the parser recurses once per level). */
const MAX_DEPTH = 200;

/** Steps the backtracking matcher may take per search, plus `BUDGET_PER_CHAR` per input character. */
const BUDGET = 1_000_000;
const BUDGET_PER_CHAR = 100;

/**
 * The outcome of a search: the pattern matched.
 *
 * @internal
 */
export const MATCHED = 1;
/**
 * The outcome of a search: the pattern did not match.
 *
 * @internal
 */
export const UNMATCHED = 0;
/**
 * The outcome of a search: a pattern with back-references or lookahead used
 * up its step budget before the answer was known.
 *
 * @internal
 */
export const EXHAUSTED = -1;

/** Tests one code point. */
type CharPredicate = (cp: number) => boolean;

/** The live threads of a Pike VM step, in priority order. */
interface Threads {
  readonly pcs: Array<number>;
  readonly caps: Array<ReadonlyArray<number>>;
}

/**
 * A compiled pattern.
 *
 * @internal
 */
export interface Regex {
  /** The pattern as written. */
  readonly source: string;
  /** The number of capturing groups. */
  readonly groups: number;
  /** Whether a search is linear in the input (no back-reference, no lookahead). */
  readonly linear: boolean;
  /** The program: `WIDTH` numbers per instruction, jumps as offsets into it. */
  readonly code: ReadonlyArray<number>;
  readonly predicates: ReadonlyArray<CharPredicate>;
  /** Capture slots plus loop registers. */
  readonly slots: number;
  /** Whether a match can only start at the start of the input. */
  readonly anchored: boolean;
  /** The text of a pattern that is one literal string, matched with `includes`. */
  readonly literal: Option.Option<string>;
  readonly ignoreCase: boolean;
  /** Pike VM scratch space, reused by every search (a search is synchronous). */
  readonly seen: Int32Array;
  readonly current: Threads;
  readonly next: Threads;
  readonly stack: Array<number>;
  readonly stackCaps: Array<ReadonlyArray<number>>;
  /** Where a search by `States` starts, once one has; `None` if the pattern can't be searched so. */
  states?: Option.Option<States>;
  /** The generation `seen` is compared with; bumped for every thread list. */
  generation: number;
}

// -----------------------------------------------------------------------------
// Fragments
// -----------------------------------------------------------------------------

/** A piece of a program under construction, its jumps relative (in instructions). */
interface Fragment {
  readonly code: ReadonlyArray<number>;
  /** Whether the fragment can match the empty string. */
  readonly nullable: boolean;
}

const EMPTY: Fragment = { code: [], nullable: true };

const instruction = (op: number, value: number, second: number, nullable: boolean): Fragment => ({
  code: [op, value, second],
  nullable,
});

const sizeOf = (fragment: Fragment): number => fragment.code.length / WIDTH;

const concat = (left: Fragment, right: Fragment): Fragment => ({
  code: [...left.code, ...right.code],
  nullable: left.nullable && right.nullable,
});

const alternate = (left: Fragment, right: Fragment): Fragment => ({
  code: [SPLIT, 1, sizeOf(left) + 2, ...left.code, JMP, sizeOf(right) + 1, 0, ...right.code],
  nullable: left.nullable || right.nullable,
});

const optional = (fragment: Fragment, greedy: boolean): Fragment => {
  const skip = sizeOf(fragment) + 1;
  return { code: [SPLIT, greedy ? 1 : skip, greedy ? skip : 1, ...fragment.code], nullable: true };
};

/** `f*`. A body that can match nothing is guarded, so an empty iteration ends the loop. */
const star = (fragment: Fragment, greedy: boolean, register: number): Fragment => {
  const body = fragment.nullable
    ? [MARK, register, 0, ...fragment.code, CHECK, register, 0]
    : fragment.code;
  const exit = body.length / WIDTH + 2;
  return {
    code: [SPLIT, greedy ? 1 : exit, greedy ? exit : 1, ...body, JMP, 1 - exit, 0],
    nullable: true,
  };
};

// -----------------------------------------------------------------------------
// Character predicates
// -----------------------------------------------------------------------------

const UNKNOWN = 0;
const YES = 1;
const NO = 2;

/** A predicate with its ASCII answers remembered. */
const remembered = (predicate: CharPredicate): CharPredicate => {
  const ascii = new Int8Array(128);
  return (cp) => {
    if (cp >= 128) return predicate(cp);
    const known = ascii[cp];
    if (known !== UNKNOWN) return known === YES;
    const answer = predicate(cp);
    ascii[cp] = answer ? YES : NO;
    return answer;
  };
};

const hex = (cp: number): string => `\\u{${cp.toString(16)}}`;

/** Accepts no code point. */
const NOTHING: CharPredicate = () => false;

const anyOf =
  (predicates: ReadonlyArray<CharPredicate>): CharPredicate =>
  (cp) =>
    predicates.some((predicate) => predicate(cp));

const isWordChar = (cp: number): boolean =>
  (cp >= 48 && cp <= 57) || (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122) || cp === 95;

const hasCase = (cp: number): boolean => {
  const codePoint = String.fromCodePoint(cp);
  return codePoint.toLowerCase() !== codePoint || codePoint.toUpperCase() !== codePoint;
};

// -----------------------------------------------------------------------------
// The XPath / XML Schema character classes
// -----------------------------------------------------------------------------

const NAME_START =
  ':A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}';
const NAME_CHAR = `${NAME_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040`;

/** A character class body, and whether the class is complemented. */
interface ClassBody {
  readonly body: string;
  readonly negated: boolean;
}

/** A lookup table keyed by escape letter. */
interface Table<A> {
  readonly [key: string]: A;
}

/** Class bodies of the XML Schema multi-character escapes. */
const XPATH_CLASSES: Table<ClassBody> = {
  d: { body: '\\p{Nd}', negated: false },
  D: { body: '\\p{Nd}', negated: true },
  w: { body: '\\p{L}\\p{M}\\p{N}\\p{S}', negated: false },
  W: { body: '\\p{L}\\p{M}\\p{N}\\p{S}', negated: true },
  s: { body: ' \\t\\n\\r', negated: false },
  S: { body: ' \\t\\n\\r', negated: true },
  i: { body: NAME_START, negated: false },
  I: { body: NAME_START, negated: true },
  c: { body: NAME_CHAR, negated: false },
  C: { body: NAME_CHAR, negated: true },
};

/** Class bodies of the ECMAScript class escapes (the engine's own definitions). */
const ECMA_CLASSES: Table<ClassBody> = {
  d: { body: '\\d', negated: false },
  D: { body: '\\d', negated: true },
  w: { body: '\\w', negated: false },
  W: { body: '\\w', negated: true },
  s: { body: '\\s', negated: false },
  S: { body: '\\s', negated: true },
};

/** The control characters with a letter escape in both dialects. */
const CONTROL_ESCAPES: Table<number> = { n: 10, r: 13, t: 9, f: 12, v: 11 };

// -----------------------------------------------------------------------------
// Parser
// -----------------------------------------------------------------------------

/**
 * The syntax a pattern is written in.
 *
 * @internal
 */
export type Dialect = 'xpath' | 'ecma';

/** What a character class holds: a character, or a class escape. */
type ClassMember =
  | { readonly kind: 'char'; readonly cp: number }
  | { readonly kind: 'class'; readonly body: string; readonly negated: boolean };

/** An escape: a character, a class, an assertion or a back-reference. */
type Escape =
  | ClassMember
  | { readonly kind: 'assert'; readonly assertion: number }
  | { readonly kind: 'backref'; readonly group: number };

const DIGIT = /^[0-9]$/;
const ALPHANUMERIC = /^[0-9A-Za-z]$/;
const QUANTIFIER = /^\{(\d+)(?:(,)(\d*))?\}/;
const GROUP_NAME = /^<([A-Za-z_$][\w$]*)>/;
const XPATH_SPACE = /^[\t\n\r ]$/;

/** Removes the whitespace the `x` flag ignores: all of it, except inside a character class. */
const withoutSpace = (pattern: string): string => {
  let out = '';
  let classes = 0;
  let escaped = false;
  for (const character of pattern) {
    if (classes === 0 && XPATH_SPACE.test(character)) continue;
    out += character;
    if (escaped) escaped = false;
    else if (character === '\\') escaped = true;
    else if (character === '[') classes++;
    else if (character === ']' && classes > 0) classes--;
  }
  return out;
};

class Parser {
  i = 0;
  groups = 0;
  registers = 0;
  depth = 0;
  backtracks = false;
  readonly src: string;
  readonly xpath: boolean;
  readonly ignoreCase: boolean;
  readonly multiline: boolean;
  readonly dotAll: boolean;
  /** The groups whose closing parenthesis is still to come. */
  readonly open: Array<number> = [];
  readonly predicates: Array<CharPredicate> = [];
  readonly predicateIndex = MutableHashMap.empty<string, number>();
  readonly names = MutableHashMap.empty<string, number>();

  constructor(src: string, dialect: Dialect, flags: string) {
    this.src = flags.includes('x') && !flags.includes('q') ? withoutSpace(src) : src;
    this.xpath = dialect === 'xpath';
    this.ignoreCase = flags.includes('i');
    this.multiline = flags.includes('m');
    this.dotAll = flags.includes('s');
  }

  fail(message: string): never {
    throw new SyntaxError(`${message} at ${this.i} in /${this.src}/`);
  }

  /** The character at the cursor (empty at the end). */
  peek(): string {
    return this.src.charAt(this.i);
  }

  eat(text: string): boolean {
    if (!this.src.startsWith(text, this.i)) return false;
    this.i += text.length;
    return true;
  }

  /** Reads the code point at the cursor. */
  codePoint(): number {
    const cp = this.src.codePointAt(this.i);
    if (cp === undefined) return this.fail('unexpected end of pattern');
    this.i += cp > 0xffff ? 2 : 1;
    return cp;
  }

  checkSize(fragment: Fragment): Fragment {
    return sizeOf(fragment) > MAX_INSTRUCTIONS
      ? this.fail(`pattern is too large (more than ${MAX_INSTRUCTIONS} instructions)`)
      : fragment;
  }

  /** A test for a one-character JavaScript pattern. */
  tester(source: string, ignoreCase: boolean): CharPredicate {
    const compiled = Result.try(() => new RegExp(`^(?:${source})$`, ignoreCase ? 'iu' : 'u'));
    if (Result.isFailure(compiled)) return this.fail('invalid character class');
    const re = compiled.success;
    return (cp) => re.test(String.fromCodePoint(cp));
  }

  /** The instruction for a predicate, which is built once per `key`. */
  set(key: string, build: () => CharPredicate): Fragment {
    const known = MutableHashMap.get(this.predicateIndex, key);
    if (Option.isSome(known)) return instruction(SET, known.value, 0, false);
    const index = this.predicates.push(remembered(build())) - 1;
    MutableHashMap.set(this.predicateIndex, key, index);
    return instruction(SET, index, 0, false);
  }

  /** A one-character JavaScript pattern, matched with the pattern's `i` flag. */
  predicate(source: string): Fragment {
    return this.set(source, () => this.tester(source, this.ignoreCase));
  }

  /** A literal character, compared through a predicate when letter case is ignored. */
  literal(cp: number): Fragment {
    return this.ignoreCase && hasCase(cp)
      ? this.predicate(hex(cp))
      : instruction(CHAR, cp, 0, false);
  }

  // ---- escapes ---------------------------------------------------------------

  hexDigits(count: number): number {
    const digits = this.src.slice(this.i, this.i + count);
    if (digits.length !== count || !/^[0-9A-Fa-f]+$/.test(digits)) {
      return this.fail('invalid hexadecimal escape');
    }
    this.i += count;
    return Number.parseInt(digits, 16);
  }

  /** `\uHHHH` or `\u{H…}` (cursor after the `u`). */
  unicodeEscape(): number {
    if (!this.eat('{')) return this.hexDigits(4);
    const end = this.src.indexOf('}', this.i);
    const digits = end === -1 ? '' : this.src.slice(this.i, end);
    const cp = /^[0-9A-Fa-f]{1,6}$/.test(digits) ? Number.parseInt(digits, 16) : -1;
    if (cp < 0 || cp > 0x10ffff) return this.fail('invalid Unicode escape');
    this.i = end + 1;
    return cp;
  }

  /** `\p{…}` / `\P{…}` (cursor after the letter). */
  property(negated: boolean): Escape {
    const end = this.src.indexOf('}', this.i);
    if (this.peek() !== '{' || end === -1) return this.fail('invalid property escape');
    const name = this.src.slice(this.i + 1, end);
    this.i = end + 1;
    if (!this.xpath || !name.startsWith('Is')) {
      return { kind: 'class', body: `\\p{${name}}`, negated };
    }
    const block = blockOf(name.slice(2));
    return Option.isNone(block)
      ? this.fail(`unsupported block ${name}`)
      : {
          kind: 'class',
          body: `${hex(block.value.first)}-${hex(block.value.last)}`,
          negated,
        };
  }

  /** A numbered back-reference (cursor after its first digit, `first`). */
  backreference(first: string): Escape {
    let group = Number(first);
    for (;;) {
      const next = group * 10 + Number(this.peek());
      if (!DIGIT.test(this.peek()) || next > this.groups) break;
      group = next;
      this.i++;
    }
    if (group > this.groups) return this.fail(`no group ${group} to refer back to`);
    return this.closedGroup(group);
  }

  /** A back-reference, which in XPath cannot be to a group it is inside. */
  closedGroup(group: number): Escape {
    return this.xpath && this.open.includes(group)
      ? this.fail(`back-reference inside group ${group}`)
      : { kind: 'backref', group };
  }

  /** `\k<name>` (cursor after the `k`). */
  namedBackreference(): Escape {
    const name = GROUP_NAME.exec(this.src.slice(this.i));
    const group = Option.flatMap(Option.fromNullOr(name), (match) =>
      MutableHashMap.get(this.names, match[1] ?? ''),
    );
    if (name === null || Option.isNone(group)) return this.fail('invalid named back-reference');
    this.i += name[0].length;
    return this.closedGroup(group.value);
  }

  /** The escapes with a letter that both dialects read the same way, if `character` is one. */
  sharedEscape(character: string): Option.Option<Escape> {
    const control = CONTROL_ESCAPES[character];
    if (control !== undefined) return Option.some({ kind: 'char', cp: control });
    if (character === 'p' || character === 'P')
      return Option.some(this.property(character === 'P'));
    if (character === 'x') return Option.some({ kind: 'char', cp: this.hexDigits(2) });
    if (character === 'u') return Option.some({ kind: 'char', cp: this.unicodeEscape() });
    if (character === 'b') return Option.some({ kind: 'assert', assertion: AT_WORD_BOUNDARY });
    if (character === 'B') return Option.some({ kind: 'assert', assertion: NOT_AT_WORD_BOUNDARY });
    if (character === 'k') return Option.some(this.namedBackreference());
    if (character >= '1' && character <= '9') return Option.some(this.backreference(character));
    return Option.none();
  }

  /** Reads an escape (cursor after the backslash). */
  escape(): Escape {
    const start = this.i;
    const cp = this.codePoint();
    const codePoint = String.fromCodePoint(cp);
    const classes = this.xpath ? XPATH_CLASSES : ECMA_CLASSES;
    const cls = classes[codePoint];
    if (cls !== undefined) return { kind: 'class', ...cls };
    const shared = this.sharedEscape(codePoint);
    if (Option.isSome(shared)) return shared.value;
    if (codePoint === '0' && !this.xpath) return { kind: 'char', cp: 0 };
    if (codePoint === 'c' && /^[A-Za-z]$/.test(this.peek())) {
      return { kind: 'char', cp: this.codePoint() % 32 };
    }
    if (!ALPHANUMERIC.test(codePoint)) return { kind: 'char', cp };
    this.i = start;
    return this.fail(`invalid escape \\${codePoint}`);
  }

  // ---- character classes -----------------------------------------------------

  /** An ECMAScript class, taken as written (cursor after `[`). */
  ecmaClass(): Fragment {
    const start = this.i - 1;
    for (;;) {
      const peekText = this.peek();
      if (peekText === '') this.fail('unterminated character class');
      this.i += peekText === '\\' ? 2 : 1;
      if (peekText === ']') break;
    }
    return this.predicate(this.src.slice(start, this.i));
  }

  /** One end of a range or a single member of an XPath class: a character, or a class escape. */
  classMember(): ClassMember {
    if (!this.eat('\\')) return { kind: 'char', cp: this.codePoint() };
    const escape = this.escape();
    return escape.kind === 'char' || escape.kind === 'class'
      ? escape
      : this.fail('invalid escape in a character class');
  }

  /**
   * Reads an XPath class (cursor after `[`): its members and a subtracted
   * class. The `i` flag applies to its characters and ranges, not to its
   * escapes (`\p{Lu}` stays upper case).
   */
  xpathClass(): CharPredicate {
    const negated = this.eat('^');
    if (this.peek() === ']') this.fail('empty character class');
    const characters: Array<string> = [];
    const escapes: Array<string> = [];
    let subtracted: CharPredicate = NOTHING;
    while (!this.eat(']')) {
      if (this.peek() === '') this.fail('unterminated character class');
      if (this.eat('-[')) {
        subtracted = this.xpathClass();
        if (!this.eat(']')) this.fail('expected ] after class subtraction');
        break;
      }
      const member = this.classMember();
      if (member.kind === 'char') characters.push(this.rangeFrom(member.cp));
      else escapes.push(`[${member.negated ? '^' : ''}${member.body}]`);
    }
    const member = this.members(characters, escapes);
    return (cp) => member(cp) !== negated && !subtracted(cp);
  }

  /** A test for any of a class's characters and ranges, or its escapes. */
  members(characters: ReadonlyArray<string>, escapes: ReadonlyArray<string>): CharPredicate {
    return anyOf([
      ...(Array.isReadonlyArrayEmpty(characters)
        ? []
        : [this.tester(`[${characters.join('')}]`, this.ignoreCase)]),
      ...(Array.isReadonlyArrayEmpty(escapes) ? [] : [this.tester(escapes.join('|'), false)]),
    ]);
  }

  /** A class member that starts at `low`: the character, or a range to the next one. */
  rangeFrom(low: number): string {
    const next = this.src.charAt(this.i + 1);
    if (this.peek() !== '-' || next === ']' || next === '[' || next === '') return hex(low);
    this.i++;
    const high = this.classMember();
    if (high.kind !== 'char' || high.cp < low) return this.fail('invalid range in a class');
    return `${hex(low)}-${hex(high.cp)}`;
  }

  // ---- atoms -----------------------------------------------------------------

  /** A group (cursor after `(`). */
  group(): Fragment {
    this.depth++;
    if (this.depth > MAX_DEPTH) return this.fail('groups nest too deeply');
    const fragment = this.groupBody();
    if (!this.eat(')')) return this.fail('unterminated group');
    this.depth--;
    return fragment;
  }

  groupBody(): Fragment {
    if (this.eat('?:')) return this.alternation();
    if (this.eat('?=')) return this.lookahead(0);
    if (this.eat('?!')) return this.lookahead(1);
    if (this.src.startsWith('?<=', this.i) || this.src.startsWith('?<!', this.i)) {
      return this.fail('lookbehind is not supported');
    }
    const index = ++this.groups;
    this.open.push(index);
    if (this.eat('?')) {
      const name = GROUP_NAME.exec(this.src.slice(this.i));
      if (name === null) return this.fail('invalid group');
      const text = name[1] ?? '';
      if (MutableHashMap.has(this.names, text)) return this.fail(`duplicate group name ${text}`);
      this.i += name[0].length;
      MutableHashMap.set(this.names, text, index);
    }
    const fragment = this.alternation();
    this.open.pop();
    return {
      code: [SAVE, index * 2, 0, ...fragment.code, SAVE, index * 2 + 1, 0],
      nullable: fragment.nullable,
    };
  }

  lookahead(negative: number): Fragment {
    this.backtracks = true;
    const fragment = this.alternation();
    return {
      code: [LOOK, sizeOf(fragment) + 2, negative, ...fragment.code, MATCH, 0, 0],
      nullable: true,
    };
  }

  dot(): Fragment {
    if (!this.xpath) return this.predicate('[^\\n\\r\\u2028\\u2029]');
    return this.dotAll ? instruction(ANY, 0, 0, false) : this.predicate('[^\\n\\r]');
  }

  escaped(): Fragment {
    const escape = this.escape();
    if (escape.kind === 'char') return this.literal(escape.cp);
    if (escape.kind === 'class') {
      const source = `[${escape.negated ? '^' : ''}${escape.body}]`;
      return this.xpath
        ? this.set(`escape ${source}`, () => this.tester(source, false))
        : this.predicate(source);
    }
    if (escape.kind === 'assert') return instruction(ASSERT, escape.assertion, 0, true);
    this.backtracks = true;
    return instruction(BACKREF, escape.group, 0, true);
  }

  /** `^` or `$`, if one is at the cursor. */
  anchor(): Option.Option<Fragment> {
    if (this.eat('^')) {
      return Option.some(instruction(ASSERT, this.multiline ? AT_LINE_START : AT_START, 0, true));
    }
    return this.eat('$')
      ? Option.some(instruction(ASSERT, this.multiline ? AT_LINE_END : AT_END, 0, true))
      : Option.none();
  }

  /** A group, class, dot or escape, if one starts at the cursor. */
  compound(): Option.Option<Fragment> {
    if (this.eat('(')) return Option.some(this.group());
    if (this.eat('[')) {
      if (!this.xpath) return Option.some(this.ecmaClass());
      const start = this.i;
      const predicate = this.xpathClass();
      return Option.some(this.set(`class ${this.src.slice(start, this.i)}`, () => predicate));
    }
    if (this.eat('.')) return Option.some(this.dot());
    return this.eat('\\') ? Option.some(this.escaped()) : this.anchor();
  }

  /** The atom at the cursor. */
  atom(): Fragment {
    if (Option.isSome(this.bounds())) return this.fail('nothing to repeat');
    return Option.getOrElse(this.compound(), () => this.literal(this.codePoint()));
  }

  /** `f{min,max}` (`max` −1 for no upper bound), as copies of `fragment`. */
  repeat(fragment: Fragment, min: number, max: number, greedy: boolean): Fragment {
    if (max !== -1 && max < min) return this.fail('quantifier bounds are out of order');
    if (min > MAX_INSTRUCTIONS || max > MAX_INSTRUCTIONS) return this.checkSize(this.tooLarge());
    let tail = max === -1 ? star(fragment, greedy, this.registers++) : EMPTY;
    if (max !== -1) {
      for (let position = 0; position < max - min; position++) {
        tail = this.checkSize(optional(concat(fragment, tail), greedy));
      }
    }
    let head = EMPTY;
    for (let position = 0; position < min; position++) {
      head = this.checkSize(concat(head, fragment));
    }
    return this.checkSize(concat(head, tail));
  }

  /** A fragment over the cap, for a bound that alone exceeds it. */
  tooLarge(): Fragment {
    return {
      code: globalThis.Array.from({ length: (MAX_INSTRUCTIONS + 1) * WIDTH }, () => 0),
      nullable: true,
    };
  }

  /** The bounds of the quantifier at the cursor, if there is one. */
  bounds(): Option.Option<readonly [number, number]> {
    if (this.eat('*')) return Option.some([0, -1]);
    if (this.eat('+')) return Option.some([1, -1]);
    if (this.eat('?')) return Option.some([0, 1]);
    const match = QUANTIFIER.exec(this.src.slice(this.i));
    if (match === null) return Option.none();
    this.i += match[0].length;
    const min = Number(match[1]);
    const upper = match[3] ?? '';
    return Option.some([min, match[2] === undefined ? min : upper === '' ? -1 : Number(upper)]);
  }

  /** An atom and the quantifier after it, if any (a quantifier cannot itself be repeated). */
  quantified(): Fragment {
    const before = this.groups;
    const fragment = this.atom();
    const bounds = this.bounds();
    if (Option.isNone(bounds)) return fragment;
    const [min, max] = bounds.value;
    const greedy = !this.eat('?');
    if (Option.isSome(this.bounds())) return this.fail('nothing to repeat');
    // Every iteration starts with the groups inside it unset, as if it were the first.
    const iteration =
      this.groups > before
        ? concat(instruction(RESET, before + 1, this.groups, true), fragment)
        : fragment;
    return this.repeat(iteration, min, max, greedy);
  }

  sequence(): Fragment {
    let currentEmpty = EMPTY;
    for (;;) {
      const peekText = this.peek();
      if (peekText === '' || peekText === '|' || peekText === ')') break;
      currentEmpty = this.checkSize(concat(currentEmpty, this.quantified()));
    }
    return currentEmpty;
  }

  alternation(): Fragment {
    const first = this.sequence();
    return this.eat('|') ? this.checkSize(alternate(first, this.alternation())) : first;
  }

  /** A pattern taken literally (the XPath `q` flag). */
  quoted(): Fragment {
    let currentEmpty = EMPTY;
    while (this.i < this.src.length) {
      currentEmpty = this.checkSize(concat(currentEmpty, this.literal(this.codePoint())));
    }
    return currentEmpty;
  }

  parse(literally: boolean): Fragment {
    const fragment = literally ? this.quoted() : this.alternation();
    return this.i < this.src.length ? this.fail('unmatched )') : fragment;
  }
}

// -----------------------------------------------------------------------------
// Assembly
// -----------------------------------------------------------------------------

/** The operand positions (1 for `a`, 2 for `b`) that hold a jump, by opcode. */
const jumpOperands = (op: number): ReadonlyArray<number> =>
  op === SPLIT ? [1, 2] : op === JMP || op === LOOK ? [1] : [];

/** Makes the jumps absolute offsets and gives the loop registers their slots. */
const assemble = (body: Fragment, groups: number): Array<number> => {
  const code = [SAVE, 0, 0, ...body.code, SAVE, 1, 0, MATCH, 0, 0];
  const firstRegister = (groups + 1) * 2;
  code.forEach((op, at) => {
    if (at % WIDTH !== 0) return;
    jumpOperands(op).forEach((operand) => {
      code[at + operand] = at + (code[at + operand] ?? 0) * WIDTH;
    });
    if (op === MARK || op === CHECK) code[at + 1] = firstRegister + (code[at + 1] ?? 0);
  });
  return code;
};

/** The text of a body that is only literal characters. */
const literalOf = (body: Fragment): Option.Option<string> => {
  const cps = body.code.filter((_, at) => at % WIDTH === 1);
  return body.code.every((op, at) => at % WIDTH !== 0 || op === CHAR) &&
    Array.isReadonlyArrayNonEmpty(cps)
    ? Option.some(String.fromCodePoint(...cps))
    : Option.none();
};

const XPATH_FLAGS = 'smixq';

/**
 * Compiles a pattern. `flags` are the XPath flags (`s`, `m`, `i`, `x`, `q`);
 * the `ecma` dialect takes only `i`. Fails with a message for a pattern that
 * is malformed, uses lookbehind, or compiles to more than
 * {@link MAX_INSTRUCTIONS} instructions.
 *
 * @internal
 */
export const compile = (
  pattern: string,
  dialect: Dialect,
  flags = '',
): Result.Result<Regex, string> => {
  const allowed = dialect === 'xpath' ? XPATH_FLAGS : 'i';
  const unsupported = globalThis.Array.from(flags).find((flag) => !allowed.includes(flag));
  if (unsupported !== undefined) {
    return Result.fail(`unsupported regular expression flag '${unsupported}'`);
  }
  const parser = new Parser(pattern, dialect, flags);
  return Result.try({
    try: (): Regex => {
      const body = parser.parse(flags.includes('q'));
      const code = assemble(body, parser.groups);
      return {
        source: pattern,
        groups: parser.groups,
        linear: !parser.backtracks,
        code,
        predicates: parser.predicates,
        slots: (parser.groups + 1) * 2 + parser.registers,
        anchored: code[WIDTH] === ASSERT && code[WIDTH + 1] === AT_START,
        literal: parser.ignoreCase ? Option.none() : literalOf(body),
        ignoreCase: parser.ignoreCase,
        seen: new Int32Array(code.length),
        current: { pcs: [], caps: [] },
        next: { pcs: [], caps: [] },
        stack: [],
        stackCaps: [],
        generation: 0,
      };
    },
    catch: (entry) => (entry instanceof SyntaxError ? entry.message : String(entry)),
  });
};

/** Compiled patterns by dialect, flags and pattern: a data-supplied pattern is matched once per value. */
const cache = MutableHashMap.empty<string, Result.Result<Regex, string>>();
const CACHE_SIZE = 1000;

/**
 * {@link compile}, remembering the result (the last thousand patterns).
 *
 * @internal
 */
export const compileCached = (
  pattern: string,
  dialect: Dialect,
  flags = '',
): Result.Result<Regex, string> => {
  const key = `${dialect}/${flags}/${pattern}`;
  const known = MutableHashMap.get(cache, key);
  if (Option.isSome(known)) return known.value;
  const compiled = compile(pattern, dialect, flags);
  if (MutableHashMap.size(cache) >= CACHE_SIZE) MutableHashMap.clear(cache);
  MutableHashMap.set(cache, key, compiled);
  return compiled;
};

// -----------------------------------------------------------------------------
// Matching
// -----------------------------------------------------------------------------

const widthOf = (cp: number): number => (cp > 0xffff ? 2 : 1);

const NEWLINE = 10;

const wordAt = (input: string, pos: number): boolean =>
  pos >= 0 && pos < input.length && isWordChar(input.charCodeAt(pos));

/** Whether assertion `kind` holds at `pos`. */
const holds = (kind: number, input: string, pos: number): boolean => {
  if (kind === AT_START) return pos === 0;
  if (kind === AT_END) return pos === input.length;
  // A newline that ends the input ends its last line; no empty line follows it.
  if (kind === AT_LINE_START) {
    return pos === 0 || (pos < input.length && input.charCodeAt(pos - 1) === NEWLINE);
  }
  if (kind === AT_LINE_END) {
    return pos === input.length
      ? input.charCodeAt(pos - 1) !== NEWLINE
      : input.charCodeAt(pos) === NEWLINE;
  }
  const boundary = wordAt(input, pos - 1) !== wordAt(input, pos);
  return kind === AT_WORD_BOUNDARY ? boundary : !boundary;
};

/** Whether the consuming instruction at `pc` accepts code point `cp` (−1 at the end of input). */
const accepts = (re: Regex, pc: number, cp: number): boolean => {
  const op = re.code[pc];
  const codeEntry = re.code[pc + 1] ?? 0;
  if (cp < 0) return false;
  if (op === CHAR) return cp === codeEntry;
  if (op === ANY) return true;
  const predicate = re.predicates[codeEntry];
  return op === SET && predicate !== undefined && predicate(cp);
};

const NO_CAPTURES: ReadonlyArray<number> = [];

const withSlot = (
  caps: ReadonlyArray<number>,
  slot: number,
  pos: number,
): ReadonlyArray<number> => {
  const copy = caps.slice();
  copy[slot] = pos;
  return copy;
};

/** The captures, if they are tracked, with groups `first` to `last` unset. */
const withoutGroups = (
  caps: ReadonlyArray<number>,
  first: number,
  last: number,
): ReadonlyArray<number> =>
  caps === NO_CAPTURES ? caps : caps.slice().fill(-1, first * 2, last * 2 + 2);

/**
 * Adds the thread at `pc0` to `list`, following jumps, splits, saves and
 * assertions to the consuming instructions (and `MATCH`) they lead to, in
 * priority order. Each instruction joins a list at most once per position.
 */
const addThread = (
  re: Regex,
  list: Threads,
  pc0: number,
  input: string,
  pos: number,
  caps0: ReadonlyArray<number>,
): void => {
  const { code, seen, stack, stackCaps, generation } = re;
  const tracking = caps0 !== NO_CAPTURES;
  const push = (pc: number, caps: ReadonlyArray<number>): void => {
    stack.push(pc);
    stackCaps.push(caps);
  };
  /** Follows the instruction at `pc` if it consumes nothing; false for one that joins the list. */
  const follow = (pc: number, caps: ReadonlyArray<number>): boolean => {
    const op = code[pc] ?? MATCH;
    const codeEntry = code[pc + 1] ?? 0;
    const second = code[pc + 2] ?? 0;
    if (op === JMP) push(codeEntry, caps);
    else if (op === SPLIT) {
      push(second, caps);
      push(codeEntry, caps);
    } else if (op === SAVE) push(pc + WIDTH, tracking ? withSlot(caps, codeEntry, pos) : caps);
    else if (op === MARK || op === CHECK) push(pc + WIDTH, caps);
    else if (op === RESET) {
      push(pc + WIDTH, withoutGroups(caps, codeEntry, second));
    } else if (op !== ASSERT) return false;
    else if (holds(codeEntry, input, pos)) push(pc + WIDTH, caps);
    return true;
  };
  push(pc0, caps0);
  for (;;) {
    const pc = stack.pop();
    const caps = stackCaps.pop();
    if (pc === undefined || caps === undefined) break;
    if (seen[pc] === generation) continue;
    seen[pc] = generation;
    if (!follow(pc, caps)) {
      list.pcs.push(pc);
      list.caps.push(caps);
    }
  }
};

const clear = (list: Threads): void => {
  list.pcs.length = 0;
  list.caps.length = 0;
};

/**
 * Searches `input` from `from` on the Pike VM. With `captures`, finds the
 * leftmost match (preferring what a backtracking matcher would find first)
 * and writes its slots; without, stops at the first evidence of any match.
 */
const pike = (
  re: Regex,
  input: string,
  from: number,
  captures: Option.Option<Array<number>>,
): number => {
  const tracking = Option.isSome(captures);
  const initial: ReadonlyArray<number> = tracking
    ? globalThis.Array.from({ length: re.slots }, () => -1)
    : NO_CAPTURES;
  let current = re.current;
  let next = re.next;
  clear(current);
  let matched = false;
  let pos = from;
  re.generation++;
  for (;;) {
    if (!matched) addThread(re, current, 0, input, pos, initial);
    if (exhausted(re, current, matched)) break;
    const cp = codePointOr(input, pos);
    const after = pos + widthOf(cp);
    re.generation++;
    clear(next);
    const live = current;
    const found = stepThreads(re, live, next, cp, input, after, initial, captures);
    matched ||= found;
    if ((found && !tracking) || pos >= input.length) break;
    current = next;
    next = live;
    pos = after;
  }
  return matched ? MATCHED : UNMATCHED;
};

/** No thread is left and none can start: the search is over. */
const exhausted = (re: Regex, current: Threads, matched: boolean): boolean =>
  Array.isReadonlyArrayEmpty(current.pcs) && (matched || re.anchored);

/** The code point at `pos`, or -1 at the end of the input. */
const codePointOr = (input: string, pos: number): number =>
  pos < input.length ? (input.codePointAt(pos) ?? -1) : -1;

/**
 * Advances every thread of `live` over `cp` into `next`, in priority order,
 * until one reaches `MATCH` (whose captures are written). True on a match.
 */
const stepThreads = (
  re: Regex,
  live: Threads,
  next: Threads,
  cp: number,
  input: string,
  after: number,
  initial: ReadonlyArray<number>,
  captures: Option.Option<Array<number>>,
): boolean =>
  live.pcs.some((pc, index) => {
    if (re.code[pc] === MATCH) {
      if (Option.isSome(captures)) writeCaptures(captures.value, live.caps[index] ?? NO_CAPTURES);
      return true;
    }
    if (accepts(re, pc, cp))
      addThread(re, next, pc + WIDTH, input, after, live.caps[index] ?? initial);
    return false;
  });

const writeCaptures = (into: Array<number>, caps: ReadonlyArray<number>): void => {
  into.length = 0;
  caps.forEach((value) => into.push(value));
};

// ---- the Pike VM with its thread lists remembered ---------------------------

/** The threads alive at a position, and where each ASCII character takes them. */
interface State {
  readonly pcs: ReadonlyArray<number>;
  /** Whether a match was found, and whether one is if the input ends here. */
  readonly isMatch: boolean;
  readonly isMatchAtEnd: boolean;
  readonly next: Array<State>;
}

/** How many thread lists are remembered for a pattern before its searches go back to the VM. */
const MAX_STATES = 128;
const ASCII = 128;

/**
 * Searches for any match by the lists of threads the Pike VM would go through, each worked out
 * once. Only what is at a position may decide which threads are alive, so the start and the end
 * of the input are the only assertions it knows.
 */
class States {
  private readonly known = new Map<string, State>();
  private readonly start: State;
  private readonly re: Regex;

  constructor(re: Regex) {
    this.re = re;
    this.start = this.stateOf([0], true);
  }

  static of(re: Regex): Option.Option<States> {
    for (let pc = 0; pc < re.code.length; pc += WIDTH) {
      const kind = re.code[pc + 1];
      if (re.code[pc] === ASSERT && kind !== AT_START && kind !== AT_END) return Option.none();
    }
    return Option.some(new States(re));
  }

  /** Whether `re` matches in `input`, or `None` if it takes too many states to tell. */
  search(input: string): Option.Option<boolean> {
    let state = this.start;
    let pos = 0;
    while (pos < input.length && !state.isMatch) {
      if (this.re.anchored && Array.isReadonlyArrayEmpty(state.pcs)) return Option.some(false);
      const unit = input.charCodeAt(pos);
      const known = unit < ASCII ? state.next[unit] : undefined;
      if (known !== undefined) {
        state = known;
        pos++;
        continue;
      }
      if (this.known.size >= MAX_STATES) return Option.none();
      const cp = codePointOr(input, pos);
      const next = this.after(state, cp);
      if (cp < ASCII) state.next[cp] = next;
      state = next;
      pos += widthOf(cp);
    }
    return Option.some(state.isMatch || (pos >= input.length && state.isMatchAtEnd));
  }

  private after(state: State, cp: number): State {
    const from = state.pcs.flatMap((pc) => (accepts(this.re, pc, cp) ? [pc + WIDTH] : []));
    return this.stateOf([0, ...Array.dedupe(from)], false);
  }

  /** The state whose threads start at `from`, at the start of the input or after it. */
  private stateOf(from: ReadonlyArray<number>, isStart: boolean): State {
    const key = `${isStart ? '^' : ''}${from.toSorted((left, right) => left - right).join()}`;
    const known = this.known.get(key);
    if (known !== undefined) return known;
    const pcs = isStart ? this.follow(from, '-', 0) : this.follow(from, '--', 1);
    const atEnd = isStart ? this.follow(from, '', 0) : this.follow(from, '-', 1);
    const isMatching = (pc: number): boolean => this.re.code[pc] === MATCH;
    const state: State = {
      pcs: pcs.filter((pc) => !isMatching(pc)),
      isMatch: pcs.some(isMatching),
      isMatchAtEnd: atEnd.some(isMatching),
      next: [],
    };
    this.known.set(key, state);
    return state;
  }

  /** The threads that `from` lead to at a position of an input like `input`. */
  private follow(from: ReadonlyArray<number>, input: string, pos: number): ReadonlyArray<number> {
    const list: Threads = { pcs: [], caps: [] };
    this.re.generation++;
    for (const pc of from) addThread(this.re, list, pc, input, pos, NO_CAPTURES);
    return list.pcs;
  }
}

const linearTest = (re: Regex, input: string): number => {
  re.states ??= States.of(re);
  const found = Option.flatMap(re.states, (states) => states.search(input));
  if (Option.isSome(found)) return found.value ? MATCHED : UNMATCHED;
  re.states = Option.none();
  return pike(re, input, 0, Option.none());
};

// ---- the bounded backtracking matcher ---------------------------------------

const BRANCH = 0;
const RESTORE = 1;

/**
 * Matches a program with back-references or lookahead at one start position,
 * depth first, charging every instruction to a step budget shared by the
 * whole search.
 */
class Backtracker {
  pc: number;
  pos: number;
  outcome = UNMATCHED;
  /** Triples: a branch to resume (`BRANCH`, pc, pos) or a slot to put back (`RESTORE`, slot, value). */
  readonly trail: Array<number> = [];
  readonly re: Regex;
  readonly input: string;
  readonly caps: Array<number>;
  readonly budget: { steps: number };

  constructor(
    re: Regex,
    input: string,
    caps: Array<number>,
    budget: { steps: number },
    pc: number,
    pos: number,
  ) {
    this.re = re;
    this.input = input;
    this.caps = caps;
    this.budget = budget;
    this.pc = pc;
    this.pos = pos;
  }

  set(slot: number, value: number): void {
    this.trail.push(RESTORE, slot, this.caps[slot] ?? -1);
    this.caps[slot] = value;
  }

  /** Unsets groups `first` to `last`, charging a step for each. */
  unset(first: number, last: number): void {
    this.budget.steps -= last - first;
    for (let slot = first * 2; slot <= last * 2 + 1; slot++) {
      if (this.caps[slot] !== -1) this.set(slot, -1);
    }
    this.pc += WIDTH;
  }

  /** Resumes the most recent branch, undoing the slots set since; false when none is left. */
  backtrack(): boolean {
    let resumed = false;
    for (;;) {
      const firstPopValue = this.trail.pop();
      const secondPopValue = this.trail.pop();
      const kind = this.trail.pop();
      if (kind === undefined || secondPopValue === undefined || firstPopValue === undefined) break;
      if (kind === RESTORE) {
        this.caps[secondPopValue] = firstPopValue;
        continue;
      }
      this.pc = secondPopValue;
      this.pos = firstPopValue;
      resumed = true;
      break;
    }
    return resumed;
  }

  /** The length of the text group `group` matched if it recurs here, else −1 (an unset group matches empty). */
  backreference(group: number): number {
    const start = this.caps[group * 2] ?? -1;
    const end = this.caps[group * 2 + 1] ?? -1;
    if (start < 0 || end < 0) return 0;
    const text = this.input.slice(start, end);
    const here = this.input.slice(this.pos, this.pos + text.length);
    const same = this.re.ignoreCase ? here.toLowerCase() === text.toLowerCase() : here === text;
    return same ? text.length : -1;
  }

  /** Runs the lookahead whose body starts after `pc`; keeps its captures when a positive one holds. */
  lookahead(end: number, negative: boolean): boolean {
    const inner = new Backtracker(
      this.re,
      this.input,
      this.caps.slice(),
      this.budget,
      this.pc + WIDTH,
      this.pos,
    );
    const outcome = inner.run();
    if (outcome === EXHAUSTED) {
      this.outcome = EXHAUSTED;
      return false;
    }
    const held = outcome === MATCHED;
    if (held && !negative) {
      inner.caps.forEach((value, slot) => {
        if (value !== this.caps[slot]) this.set(slot, value);
      });
    }
    this.pc = end;
    return held !== negative;
  }

  /** Executes a consuming instruction; false when it does not accept the next character. */
  consume(): boolean {
    const cp = this.pos < this.input.length ? (this.input.codePointAt(this.pos) ?? -1) : -1;
    if (!accepts(this.re, this.pc, cp)) return false;
    this.pos += widthOf(cp);
    this.pc += WIDTH;
    return true;
  }

  /** How much input a back-reference or a test (which takes none) matches here, or −1 when it fails. */
  widthHere(op: number, value: number): number {
    if (op === BACKREF) return this.backreference(value);
    const ok = op === CHECK ? this.caps[value] !== this.pos : holds(value, this.input, this.pos);
    return ok ? 0 : -1;
  }

  /** Executes a non-consuming instruction; false when it fails here. */
  advance(op: number, value: number, second: number): boolean {
    if (op === JMP) this.pc = value;
    else if (op === SPLIT) {
      this.trail.push(BRANCH, second, this.pos);
      this.pc = value;
    } else if (op === SAVE || op === MARK) {
      this.set(value, this.pos);
      this.pc += WIDTH;
    } else if (op === RESET) this.unset(value, second);
    else if (op === LOOK) return this.lookahead(value, second === 1);
    else {
      const length = this.widthHere(op, value);
      if (length < 0) return false;
      this.pos += length;
      this.pc += WIDTH;
    }
    return true;
  }

  run(): number {
    const { code } = this.re;
    for (;;) {
      this.budget.steps--;
      if (this.budget.steps < 0) {
        this.outcome = EXHAUSTED;
        break;
      }
      const op = code[this.pc] ?? MATCH;
      if (op === MATCH) {
        this.outcome = MATCHED;
        break;
      }
      const ok =
        op === CHAR || op === SET || op === ANY
          ? this.consume()
          : this.advance(op, code[this.pc + 1] ?? 0, code[this.pc + 2] ?? 0);
      if (!ok && (this.outcome === EXHAUSTED || !this.backtrack())) break;
    }
    return this.outcome;
  }
}

/** Searches `input` from `from` with the backtracking matcher, trying each start in turn. */
const backtrackingSearch = (
  re: Regex,
  input: string,
  from: number,
  captures: Array<number>,
): number => {
  const budget = { steps: BUDGET + BUDGET_PER_CHAR * input.length };
  let outcome = UNMATCHED;
  let start = from;
  for (;;) {
    const caps = globalThis.Array.from({ length: re.slots }, () => -1);
    outcome = new Backtracker(re, input, caps, budget, 0, start).run();
    if (outcome === MATCHED) writeCaptures(captures, caps);
    if (outcome !== UNMATCHED || start >= input.length || re.anchored) break;
    start += widthOf(input.codePointAt(start) ?? 0);
  }
  return outcome;
};

// -----------------------------------------------------------------------------
// Searching
// -----------------------------------------------------------------------------

/**
 * Whether `re` matches anywhere in `input`: {@link MATCHED},
 * {@link UNMATCHED}, or {@link EXHAUSTED} when a pattern with back-references
 * or lookahead ran out of steps.
 *
 * @internal
 */
export const search = (re: Regex, input: string): number => {
  if (Option.isSome(re.literal)) return input.includes(re.literal.value) ? MATCHED : UNMATCHED;
  return re.linear ? linearTest(re, input) : backtrackingSearch(re, input, 0, []);
};

/**
 * Whether `re` matches anywhere in `input`. A search that exhausts its step
 * budget counts as no match.
 *
 * @internal
 */
export const test = (re: Regex, input: string): boolean => search(re, input) === MATCHED;

/**
 * The capture slots of a match: for group `n` (0 is the whole match), its
 * start at `2n` and its end at `2n + 1`, −1 for a group that took no part.
 *
 * @internal
 */
export type Captures = ReadonlyArray<number>;

/**
 * The leftmost match of `re` in `input` at or after `from`, writing its slots
 * to `captures`. Returns the outcome of the search.
 *
 * @internal
 */
export const exec = (re: Regex, input: string, from: number, captures: Array<number>): number =>
  re.linear
    ? pike(re, input, from, Option.some(captures))
    : backtrackingSearch(re, input, from, captures);

/**
 * The text of group `count` in a match, none for a group that took no part.
 *
 * @internal
 */
export const group = (input: string, captures: Captures, count: number): Option.Option<string> => {
  const start = captures[count * 2] ?? -1;
  const end = captures[count * 2 + 1] ?? -1;
  return start < 0 || end < 0 ? Option.none() : Option.some(input.slice(start, end));
};

/**
 * The first match of `re` in `input`, none when there is no match (or the
 * step budget ran out).
 *
 * @internal
 */
export const first = (re: Regex, input: string): Option.Option<Captures> => {
  const captures: Array<number> = [];
  return exec(re, input, 0, captures) === MATCHED ? Option.some(captures) : Option.none();
};

/**
 * Replaces every match of `re` in `input` with what `replacement` returns for
 * it, as a global `String.prototype.replace` does (an empty match advances one
 * character). None when the step budget ran out.
 *
 * @internal
 */
export const replaceAll = (
  re: Regex,
  input: string,
  replacement: (captures: Captures) => string,
): Option.Option<string> => {
  const out: Array<string> = [];
  const captures: Array<number> = [];
  let copied = 0;
  let from = 0;
  let outcome = UNMATCHED;
  for (;;) {
    outcome = from > input.length ? UNMATCHED : exec(re, input, from, captures);
    if (outcome !== MATCHED) break;
    const start = captures[0] ?? 0;
    const end = captures[1] ?? 0;
    out.push(input.slice(copied, start), replacement(captures));
    copied = end;
    from = end > start ? end : end + widthOf(input.codePointAt(end) ?? 0);
  }
  out.push(input.slice(copied));
  return outcome === EXHAUSTED ? Option.none() : Option.some(out.join(''));
};

const REFERENCE = /\$(\$|&|\d{1,2})/g;

/**
 * Expands a replacement template for one match, as `String.prototype.replace`
 * does: `$$` is a dollar sign, `$&` the match, `$n` / `$nn` a group (left as
 * written when the pattern has no such group).
 *
 * @internal
 */
export const expand = (re: Regex, template: string, input: string, captures: Captures): string => {
  const text = (count: number): string => Option.getOrElse(group(input, captures, count), () => '');
  return template.replace(REFERENCE, (whole: string, reference: string) => {
    if (reference === '$') return '$';
    if (reference === '&') return text(0);
    const both = Number(reference);
    if (both >= 1 && both <= re.groups) return text(both);
    const one = Number(reference.charAt(0));
    return one >= 1 && one <= re.groups ? `${text(one)}${reference.slice(1)}` : whole;
  });
};

/**
 * A parsed `fn:replace` replacement string: literal text, and the numbers of
 * the groups to put between.
 *
 * @internal
 */
export type Replacement = ReadonlyArray<string | number>;

const XPATH_REFERENCE = /\\([\\$])|\$(\d+)|[\\$]|[^\\$]+/g;

/** The group `$digits` refers to (as many digits as name a group, at least one), and the digits left over. */
const referenceIn = (digits: string, groups: number): Replacement => {
  let length = digits.length;
  while (length > 1 && Number(digits.slice(0, length)) > groups) length--;
  return [Number(digits.slice(0, length)), digits.slice(length)];
};

/**
 * Parses the replacement string of `fn:replace` for `re`: `$0` is the match,
 * `$N` a group (nothing when the pattern has no such group), and `\$` and `\\`
 * are literal. Any other `$` or `\` is an error.
 *
 * @internal
 */
export const parseReplacement = (
  re: Regex,
  template: string,
): Result.Result<Replacement, string> => {
  const parts: Array<string | number> = [];
  for (const [text, escaped, digits] of template.matchAll(XPATH_REFERENCE)) {
    if (escaped !== undefined) parts.push(escaped);
    else if (digits !== undefined) parts.push(...referenceIn(digits, re.groups));
    else if (text === '$' || text === '\\') {
      return Result.fail(`invalid ${text} in the replacement string`);
    } else parts.push(text);
  }
  return Result.succeed(parts);
};

/**
 * The text of a parsed replacement for one match.
 *
 * @internal
 */
export const fill = (replacement: Replacement, input: string, captures: Captures): string =>
  replacement
    .map((part) =>
      Predicate.isString(part) ? part : Option.getOrElse(group(input, captures, part), () => ''),
    )
    .join('');

// -----------------------------------------------------------------------------
// Automata
// -----------------------------------------------------------------------------

/**
 * A pattern as an automaton that reads one code point at a time and must match
 * the whole input. A state is the ascending offsets of the live instructions.
 *
 * @internal
 */
export interface Automaton {
  readonly start: ReadonlyArray<number>;
  readonly step: (state: ReadonlyArray<number>, cp: number) => ReadonlyArray<number>;
  readonly accepts: (state: ReadonlyArray<number>) => boolean;
  /** Tells code points apart: two with the same answers lead to the same states. */
  readonly tests: ReadonlyArray<CharPredicate>;
}

/**
 * The automaton of a pattern; `None` if it uses an assertion, a lookahead or a
 * back-reference.
 *
 * @internal
 */
export const automaton = (re: Regex): Option.Option<Automaton> => {
  const { code } = re;
  const ops = code.filter((_, at) => at % WIDTH === 0);
  if (!re.linear || ops.some((op) => op === ASSERT)) return Option.none();
  const closure = (from: ReadonlyArray<number>): ReadonlyArray<number> => {
    const seen = new Uint8Array(code.length);
    const live: Array<number> = [];
    const stack = Array.copy(from);
    for (;;) {
      const pc = stack.pop();
      if (pc === undefined) break;
      if (seen[pc] === 1) continue;
      seen[pc] = 1;
      const op = code[pc];
      if (op === JMP || op === SPLIT) stack.push(code[pc + 1] ?? 0);
      if (op === SPLIT) stack.push(code[pc + 2] ?? 0);
      else if (op === SAVE || op === MARK || op === CHECK) stack.push(pc + WIDTH);
      else if (op !== JMP) live.push(pc);
    }
    return Array.sort(live, Order.Number);
  };
  const literals = code.flatMap((op, at) =>
    at % WIDTH === 0 && op === CHAR ? [code[at + 1] ?? 0] : [],
  );
  return Option.some({
    start: closure([0]),
    step: (state, cp) => closure(state.filter((pc) => accepts(re, pc, cp)).map((pc) => pc + WIDTH)),
    accepts: (state) => state.some((pc) => code[pc] === MATCH),
    tests: [
      ...re.predicates,
      ...Array.dedupe(literals).map((cp) => (other: number) => other === cp),
    ],
  });
};

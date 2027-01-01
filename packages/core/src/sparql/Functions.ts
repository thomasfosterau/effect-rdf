/**
 * SPARQL built-in functions, XSD casts and the registry of extension
 * functions.
 *
 * Extension functions are plain synchronous functions from argument terms
 * to a term, registered by IRI and passed to the engine (see
 * `Engine.EngineOptions.functions`). They signal type errors by throwing
 * `ExpressionError` (or calling `Functions.error`).
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as BigDecimal from 'effect/BigDecimal';
import * as Equal from 'effect/Equal';
import * as Option from 'effect/Option';
import * as Record from 'effect/Record';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as Iri from '../Iri.ts';
import * as Term from '../Term.ts';
import * as Xsd from '../Xsd.ts';
import type * as Ast from './Ast.ts';
import type { Bindings } from './Bindings.ts';
import * as Hash from '../internal/hash.ts';
import * as Regex from '../internal/regex.ts';
import * as StringMap from './internal/stringMap.ts';
import * as V from './internal/values.ts';

/**
 * An expression evaluation error (a SPARQL "type error"): unbound
 * variables, wrong argument types, division by zero, …
 *
 * @since 0.1.0
 * @category errors
 */
export class ExpressionError extends Schema.TaggedError<
  ExpressionError,
  { readonly brand: unique symbol }
>()('ExpressionError', {
  message: Schema.String,
}) {}

/**
 * Signals an expression error from inside a function implementation.
 *
 * @since 0.1.0
 * @category errors
 */
export const error = (message: string): never => V.fail(message);

/**
 * The per-query context of expression evaluation.
 *
 * @since 0.1.0
 * @category models
 */
export interface FunctionContext {
  /** The value of `NOW()`: constant for the whole query. */
  readonly now: Date;
  /** The base IRI used by `IRI()` / `URI()`. */
  readonly baseIri?: string;
  /** A random number generator in [0, 1). */
  readonly random: () => number;
  /** Returns the blank node for `BNODE(label)` within the current solution. */
  readonly blankNode: (label: string | undefined, solution: Bindings) => Term.BlankNode;
}

/**
 * An extension function: receives the evaluated arguments.
 *
 * @since 0.1.0
 * @category models
 */
export type ExtensionFunction = (
  args: ReadonlyArray<Term.GroundTerm>,
  context: FunctionContext,
) => Term.GroundTerm;

/**
 * A registry of extension functions keyed by IRI.
 *
 * @since 0.1.0
 * @category models
 */
export type Registry = ReadonlyMap<string, ExtensionFunction>;

/**
 * Creates a registry from a record of IRI → function.
 *
 * @since 0.1.0
 * @category constructors
 */
export const registry = (functions: Readonly<Record<string, ExtensionFunction>>): Registry =>
  StringMap.fromEntries(Record.toEntries(functions));

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/** An argument position: absent when the call has fewer arguments (the array type cannot say). */
type Slot<T extends Term.Term = Term.Term> = T | undefined;

/** The term in a position, failing when the call has no such argument. */
const arg = <T extends Term.Term>(value: Slot<T>): T => value ?? V.fail('Missing argument');

const literalArg = (term: Slot): Term.Literal => {
  const argResult = arg(term);
  return Term.isLiteral(argResult) ? argResult : V.fail('Expected a literal');
};

const stringArg = (term: Slot): Term.Literal => {
  const argResult = arg(term);
  return V.isStringLiteral(argResult) ? argResult : V.fail('Expected a string literal');
};

const simpleArg = (term: Slot): Term.Literal => {
  const argResult = arg(term);
  return V.isSimpleString(argResult) ? argResult : V.fail('Expected a simple literal');
};

/** Argument compatibility (SPARQL 1.1 §17.4.3.1.2). */
const compatible = (left: Term.Literal, right: Term.Literal): boolean =>
  right.language === '' ||
  (left.language === right.language && Equal.equals(left.direction, right.direction));

const SURROGATE = /[\ud800-\udfff]/;

/** The characters of a text by position: the text itself when each is one code unit. */
const characters = (text: string): string | ReadonlyArray<string> =>
  SURROGATE.test(text) ? globalThis.Array.from(text) : text;

const intLiteral = (count: number | bigint): Term.Literal =>
  new Term.Literal(BigInt(count).toString(), V.dt.integer);

const numArg = (term: Slot): V.Num => V.requireNum(arg(term));

const roundNum = (
  term: Slot,
  mode: 'ceil' | 'floor' | 'half-ceil',
  fn: (x: number) => number,
): Term.Literal => {
  const num = numArg(term);
  return V.numLiteral(
    num.kind === 0
      ? num
      : num.kind === 1
        ? { kind: 1, v: BigDecimal.round(num.v, { scale: 0, mode }) }
        : num.kind === 2
          ? { kind: 2, v: fn(num.v) }
          : { kind: 3, v: fn(num.v) },
  );
};

const xpathRound = (xValue: number): number => {
  if (!Number.isFinite(xValue) || Object.is(xValue, -0)) return xValue;
  const whole = Math.floor(xValue + 0.5);
  return whole === 0 && xValue < 0 ? -0 : whole;
};

/**
 * Compiles an XPath regular expression with XPath flags. Matching it takes
 * time linear in the string (`internal/regex.ts`), whatever the pattern.
 */
const compileRegex = (pattern: string, flags: string): Regex.Regex =>
  Result.getOrElse(Regex.compileCached(pattern, 'xpath', flags), (reason) =>
    V.fail(`Invalid regular expression: ${reason}`),
  );

/** A search that used up its step budget (a pattern with back-references or lookahead) is an error. */
const exhausted = (): never => V.fail('Regular expression exceeded its step budget');

/** The flags argument of `REGEX` / `REPLACE`, absent beyond the arguments given. */
const regexFlags = (args: BuiltInArgs, index: number): string => {
  const undefinedOr = Option.fromUndefinedOr(args[index]);
  return Option.isSome(undefinedOr) ? simpleArg(undefinedOr.value).value : '';
};

const parseDateParts = (term: Slot) => {
  const lit = literalArg(term);
  const value = lit.datatype.value;
  if (
    !(
      value === `${V.XSD}dateTime` ||
      value === `${V.XSD}date` ||
      value === `${V.XSD}time` ||
      value === `${V.XSD}dateTimeStamp`
    ) ||
    !Xsd.isValidLexical(value, lit.value)
  ) {
    return V.fail('Expected an xsd:dateTime');
  }
  const match =
    /^(?:(-?\d{4,})-(\d\d)-(\d\d))?T?(?:(\d\d):(\d\d):(\d\d(?:\.\d+)?))?(Z|[+-]\d\d:\d\d)?$/.exec(
      lit.value,
    );
  if (match === null) return V.fail('Invalid date/time');
  return {
    year: match[1],
    month: match[2],
    day: match[3],
    hours: match[4],
    minutes: match[5],
    seconds: match[6],
    tz: match[7],
  };
};

const timezoneDuration = (tz: string): string => {
  if (tz === 'Z') return 'PT0S';
  const sign = tz.startsWith('-') ? '-' : '';
  const numberValue = Number(tz.slice(1, 3));
  const mi = Number(tz.slice(4, 6));
  if (numberValue === 0 && mi === 0) return 'PT0S';
  return `${sign}PT${numberValue > 0 ? `${numberValue}H` : ''}${mi > 0 ? `${mi}M` : ''}`;
};

const encodeForUri = (text: string): string =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

const uuid = (random: () => number): string => {
  // Version 4 (byte 6) and the RFC 4122 variant (byte 8).
  const bytes = globalThis.Array.from({ length: 16 }, (_, index) => {
    const whole = Math.floor(random() * 256);
    return index === 6 ? (whole & 0x0f) | 0x40 : index === 8 ? (whole & 0x3f) | 0x80 : whole;
  });
  const joinText = bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${joinText.slice(0, 8)}-${joinText.slice(8, 12)}-${joinText.slice(12, 16)}-${joinText.slice(16, 20)}-${joinText.slice(20)}`;
};

const LANG_TAG = /^[a-zA-Z]{1,8}(?:-[a-zA-Z0-9]{1,8})*$/;

// -----------------------------------------------------------------------------
// Built-in functions (strict: all arguments evaluated, errors propagate)
// -----------------------------------------------------------------------------

/**
 * The evaluated arguments of a built-in function. Positions beyond the
 * function's arity are absent (`undefined` under `noUncheckedIndexedAccess`).
 *
 * @since 0.1.0
 * @category models
 */
export type BuiltInArgs = ReadonlyArray<Term.GroundTerm>;

/**
 * Implementation of a strict built-in function.
 *
 * @since 0.1.0
 * @category models
 */
export type BuiltIn = (
  args: BuiltInArgs,
  context: FunctionContext,
  solution: Bindings,
) => Term.GroundTerm;

/** The two string arguments of a string function, which must be compatible (§17.4.3.1.2). */
const compatibleStrings = ([firstGroundTerm, secondGroundTerm]: BuiltInArgs): readonly [
  Term.Literal,
  Term.Literal,
] => {
  const firstLiteral = stringArg(firstGroundTerm);
  const secondLiteral = stringArg(secondGroundTerm);
  return compatible(firstLiteral, secondLiteral)
    ? [firstLiteral, secondLiteral]
    : V.fail('Incompatible arguments');
};

/**
 * `STRBEFORE` / `STRAFTER`: `part` of the first string around the first
 * occurrence of the second, or the empty simple literal if there is none.
 */
const around = (
  args: BuiltInArgs,
  part: (value: string, search: string, index: number) => string,
): Term.Literal => {
  const [firstLiteral, secondLiteral] = compatibleStrings(args);
  const found = firstLiteral.value.indexOf(secondLiteral.value);
  return found === -1
    ? V.simple('')
    : V.stringLike(part(firstLiteral.value, secondLiteral.value, found), firstLiteral);
};

const iriFn: BuiltIn = ([groundTerm], ctx) => {
  if (Term.isNamedNode(groundTerm)) return groundTerm;
  const value = simpleArg(groundTerm).value;
  return Term.namedNode(ctx.baseIri !== undefined ? Iri.resolve(value, ctx.baseIri) : value);
};

const hashFn =
  (transform: (s: string) => string): BuiltIn =>
  ([groundTerm]) =>
    V.simple(transform(simpleArg(groundTerm).value));

/**
 * The strict built-in functions, keyed by canonical name. Functional forms
 * (`BOUND`, `IF`, `COALESCE`, `&&`, `||`, `IN`, `EXISTS`) are handled by the
 * expression evaluator.
 *
 * @since 0.1.0
 * @category built-ins
 */
export const builtIns: Partial<Record<Ast.BuiltInName, BuiltIn>> = {
  STR: ([groundTerm]) =>
    Term.isNamedNode(groundTerm) || Term.isLiteral(groundTerm)
      ? V.simple(groundTerm.value)
      : V.fail('STR of a blank node or triple term'),
  LANG: ([groundTerm]) => V.simple(literalArg(groundTerm).language),
  LANGDIR: ([groundTerm]) => V.simple(Option.getOrElse(literalArg(groundTerm).direction, () => '')),
  LANGMATCHES: ([tag, range]) => {
    const firstLowerCase = simpleArg(tag).value.toLowerCase();
    const secondLowerCase = simpleArg(range).value.toLowerCase();
    if (secondLowerCase === '*') return V.bool(firstLowerCase !== '');
    return V.bool(
      firstLowerCase === secondLowerCase || firstLowerCase.startsWith(`${secondLowerCase}-`),
    );
  },
  DATATYPE: ([groundTerm]) => literalArg(groundTerm).datatype,
  IRI: iriFn,
  URI: iriFn,
  BNODE: (args, ctx, sol) =>
    ctx.blankNode(Array.isReadonlyArrayEmpty(args) ? undefined : simpleArg(args[0]).value, sol),
  RAND: (_, ctx) => V.numLiteral({ kind: 3, v: ctx.random() }),
  ABS: ([groundTerm]) => {
    const num = numArg(groundTerm);
    return V.numLiteral(
      num.kind === 0
        ? { kind: 0, v: num.v < 0n ? -num.v : num.v }
        : num.kind === 1
          ? { kind: 1, v: BigDecimal.abs(num.v) }
          : num.kind === 2
            ? { kind: 2, v: Math.abs(num.v) }
            : { kind: 3, v: Math.abs(num.v) },
    );
  },
  CEIL: ([groundTerm]) => roundNum(groundTerm, 'ceil', Math.ceil),
  FLOOR: ([groundTerm]) => roundNum(groundTerm, 'floor', Math.floor),
  ROUND: ([groundTerm]) => roundNum(groundTerm, 'half-ceil', xpathRound),
  CONCAT: (args) => {
    const lits = args.map(stringArg);
    const first = lits[0];
    const sameLang =
      first !== undefined &&
      first.language !== '' &&
      lits.every(
        (lit) => lit.language === first.language && Equal.equals(lit.direction, first.direction),
      );
    const value = lits.map((lit) => lit.value).join('');
    return sameLang ? V.stringLike(value, first) : V.simple(value);
  },
  SUBSTR: ([groundTerm, start, len]) => {
    const str = stringArg(groundTerm);
    const chars = characters(str.value);
    const st = V.toNumber(numArg(start));
    const from = xpathRound(st);
    let to = Infinity;
    if (len !== undefined) to = from + xpathRound(V.toNumber(numArg(len)));
    if (Number.isNaN(from) || Number.isNaN(to)) return V.stringLike('', str);
    const out = chars.slice(Math.max(from - 1, 0), Math.max(to - 1, 0));
    return V.stringLike(Predicate.isString(out) ? out : out.join(''), str);
  },
  STRLEN: ([groundTerm]) => intLiteral(characters(stringArg(groundTerm).value).length),
  REPLACE: (args) => {
    const [groundTerm, pattern, replacement] = args;
    const str = stringArg(groundTerm);
    const flags = regexFlags(args, 3);
    const re = compileRegex(simpleArg(pattern).value, flags);
    if (Regex.test(re, '')) return V.fail('REPLACE pattern matches the empty string');
    const template = simpleArg(replacement).value;
    const parts = flags.includes('q')
      ? [template]
      : Result.getOrElse(Regex.parseReplacement(re, template), V.fail);
    const replaced = Regex.replaceAll(re, str.value, (captures) =>
      Regex.fill(parts, str.value, captures),
    );
    return V.stringLike(Option.getOrElse(replaced, exhausted), str);
  },
  UCASE: ([groundTerm]) => {
    const literal = stringArg(groundTerm);
    return V.stringLike(literal.value.toUpperCase(), literal);
  },
  LCASE: ([groundTerm]) => {
    const literal = stringArg(groundTerm);
    return V.stringLike(literal.value.toLowerCase(), literal);
  },
  ENCODE_FOR_URI: ([groundTerm]) => V.simple(encodeForUri(stringArg(groundTerm).value)),
  CONTAINS: (args) => {
    const [firstLiteral, secondLiteral] = compatibleStrings(args);
    return V.bool(firstLiteral.value.includes(secondLiteral.value));
  },
  STRSTARTS: (args) => {
    const [firstLiteral, secondLiteral] = compatibleStrings(args);
    return V.bool(firstLiteral.value.startsWith(secondLiteral.value));
  },
  STRENDS: (args) => {
    const [firstLiteral, secondLiteral] = compatibleStrings(args);
    return V.bool(firstLiteral.value.endsWith(secondLiteral.value));
  },
  STRBEFORE: (args) => around(args, (text, _y, index) => text.slice(0, index)),
  STRAFTER: (args) =>
    around(args, (firstText, secondText, index) => firstText.slice(index + secondText.length)),
  YEAR: ([groundTerm]) => {
    const dateParts = parseDateParts(groundTerm);
    return dateParts.year !== undefined ? intLiteral(BigInt(dateParts.year)) : V.fail('No year');
  },
  MONTH: ([groundTerm]) => {
    const dateParts = parseDateParts(groundTerm);
    return dateParts.month !== undefined ? intLiteral(Number(dateParts.month)) : V.fail('No month');
  },
  DAY: ([groundTerm]) => {
    const dateParts = parseDateParts(groundTerm);
    return dateParts.day !== undefined ? intLiteral(Number(dateParts.day)) : V.fail('No day');
  },
  HOURS: ([groundTerm]) => {
    const dateParts = parseDateParts(groundTerm);
    return dateParts.hours !== undefined ? intLiteral(Number(dateParts.hours)) : V.fail('No hours');
  },
  MINUTES: ([groundTerm]) => {
    const dateParts = parseDateParts(groundTerm);
    return dateParts.minutes !== undefined
      ? intLiteral(Number(dateParts.minutes))
      : V.fail('No minutes');
  },
  SECONDS: ([groundTerm]) => {
    const dateParts = parseDateParts(groundTerm);
    if (dateParts.seconds === undefined) return V.fail('No seconds');
    return V.numLiteral({ kind: 1, v: BigDecimal.fromStringUnsafe(dateParts.seconds) });
  },
  TIMEZONE: ([groundTerm]) => {
    const dateParts = parseDateParts(groundTerm);
    if (dateParts.tz === undefined) return V.fail('No timezone');
    return new Term.Literal(timezoneDuration(dateParts.tz), V.dt.dayTimeDuration);
  },
  TZ: ([groundTerm]) => V.simple(parseDateParts(groundTerm).tz ?? ''),
  NOW: (_, ctx) => new Term.Literal(ctx.now.toISOString(), V.dt.dateTime),
  UUID: (_, ctx) => Term.namedNode(`urn:uuid:${uuid(ctx.random)}`),
  STRUUID: (_, ctx) => V.simple(uuid(ctx.random)),
  MD5: hashFn(Hash.md5),
  SHA1: hashFn(Hash.sha1),
  SHA256: hashFn(Hash.sha256),
  SHA384: hashFn(Hash.sha384),
  SHA512: hashFn(Hash.sha512),
  STRLANG: ([groundTerm, lang]) => {
    const lex = simpleArg(groundTerm).value;
    const tag = simpleArg(lang).value;
    if (!LANG_TAG.test(tag)) return V.fail('Invalid language tag');
    return Term.literal(lex, tag);
  },
  STRLANGDIR: ([groundTerm, lang, dir]) => {
    const lex = simpleArg(groundTerm).value;
    const tag = simpleArg(lang).value;
    const value = simpleArg(dir).value;
    if (!LANG_TAG.test(tag)) return V.fail('Invalid language tag');
    if (value !== 'ltr' && value !== 'rtl') return V.fail('Invalid base direction');
    return Term.literal(lex, { language: tag, direction: value });
  },
  STRDT: ([groundTerm, datatype]) => {
    const lex = simpleArg(groundTerm).value;
    if (!Term.isNamedNode(datatype)) return V.fail('STRDT requires an IRI');
    if (datatype.value === V.dt.langString.value || datatype.value === V.dt.dirLangString.value) {
      return V.fail('STRDT cannot create language-tagged strings');
    }
    return new Term.Literal(lex, datatype);
  },
  SAMETERM: ([firstGroundTerm, secondGroundTerm]) =>
    V.bool(arg(firstGroundTerm).key === arg(secondGroundTerm).key),
  ISIRI: ([groundTerm]) => V.bool(Term.isNamedNode(groundTerm)),
  ISURI: ([groundTerm]) => V.bool(Term.isNamedNode(groundTerm)),
  ISBLANK: ([groundTerm]) => V.bool(Term.isBlankNode(groundTerm)),
  ISLITERAL: ([groundTerm]) => V.bool(Term.isLiteral(groundTerm)),
  ISNUMERIC: ([groundTerm]) => V.bool(V.isNumeric(arg(groundTerm))),
  HASLANG: ([groundTerm]) => V.bool(Term.isLiteral(groundTerm) && groundTerm.language !== ''),
  HASLANGDIR: ([groundTerm]) =>
    V.bool(Term.isLiteral(groundTerm) && Option.isSome(groundTerm.direction)),
  REGEX: (args) => {
    const [groundTerm, pattern] = args;
    const str = stringArg(groundTerm);
    const re = compileRegex(simpleArg(pattern).value, regexFlags(args, 2));
    const outcome = Regex.search(re, str.value);
    return outcome === Regex.EXHAUSTED ? exhausted() : V.bool(outcome === Regex.MATCHED);
  },
  ISTRIPLE: ([groundTerm]) => V.bool(Term.isTriple(groundTerm)),
  TRIPLE: ([firstGroundTerm, secondGroundTerm, thirdGroundTerm]) => {
    if (!Term.isNamedNode(firstGroundTerm) && !Term.isBlankNode(firstGroundTerm)) {
      return V.fail('TRIPLE subject must be an IRI or blank node');
    }
    if (!Term.isNamedNode(secondGroundTerm)) return V.fail('TRIPLE predicate must be an IRI');
    return Term.triple(firstGroundTerm, secondGroundTerm, arg(thirdGroundTerm));
  },
  SUBJECT: ([groundTerm]) =>
    Term.isTriple(groundTerm) ? groundTerm.subject : V.fail('Not a triple term'),
  PREDICATE: ([groundTerm]) =>
    Term.isTriple(groundTerm) ? groundTerm.predicate : V.fail('Not a triple term'),
  OBJECT: ([groundTerm]) =>
    Term.isTriple(groundTerm) ? groundTerm.object : V.fail('Not a triple term'),
};

// -----------------------------------------------------------------------------
// Casts
// -----------------------------------------------------------------------------

const XSD_INTEGER_TYPE_NAMES: ReadonlyArray<string> = [
  'integer',
  'long',
  'int',
  'short',
  'byte',
  'nonNegativeInteger',
  'positiveInteger',
  'nonPositiveInteger',
  'negativeInteger',
  'unsignedLong',
  'unsignedInt',
  'unsignedShort',
  'unsignedByte',
].map((text) => V.XSD + text);
const XSD_INTEGER_TYPES = StringMap.setOf(XSD_INTEGER_TYPE_NAMES);

/** The XPath string form of a float/double (`fn:string`). */
const xpathDoubleString = (value: number): string => {
  if (Number.isNaN(value)) return 'NaN';
  if (!Number.isFinite(value)) return value > 0 ? 'INF' : '-INF';
  const abs = Math.abs(value);
  if (abs === 0) return Object.is(value, -0) ? '-0' : '0';
  if (abs >= 1e-6 && abs < 1e6) return String(value);
  return Xsd.canonicalDouble(value);
};

const castString = (term: Term.Term): string => {
  if (Term.isNamedNode(term)) return term.value;
  const literal = literalArg(term);
  const numeric = V.numeric(literal);
  if (Option.isSome(numeric)) {
    const value = numeric.value;
    if (value.kind === 0) return value.v.toString();
    if (value.kind === 1) {
      const canonicalDecimalText = Xsd.canonicalDecimal(value.v);
      return canonicalDecimalText.endsWith('.0')
        ? canonicalDecimalText.slice(0, -2)
        : canonicalDecimalText;
    }
    return xpathDoubleString(value.v);
  }
  if (
    literal.datatype.value === V.dt.boolean.value &&
    Xsd.isValidLexical(literal.datatype.value, literal.value)
  ) {
    return literal.value === 'true' || literal.value === '1' ? 'true' : 'false';
  }
  return literal.value;
};

/** A literal being cast, with the readings of it the casts share. */
interface CastSource {
  readonly target: string;
  readonly dtNode: Term.NamedNode;
  readonly l: Term.Literal;
  readonly numeric: Option.Option<V.Num>;
  /** Whether it is a valid `xsd:boolean`, and if so its value. */
  readonly isBool: boolean;
  readonly boolValue: boolean;
  /** Whether it is a simple literal, and its trimmed lexical form. */
  readonly fromString: boolean;
  readonly lexical: string;
}

const castBoolean = ({
  l: literal,
  numeric,
  isBool,
  boolValue,
  fromString,
  lexical,
}: CastSource) => {
  if (isBool) return V.bool(boolValue);
  if (Option.isSome(numeric)) return V.bool(V.ebv(literal));
  if (fromString && /^(true|false|1|0)$/.test(lexical)) {
    return V.bool(lexical === 'true' || lexical === '1');
  }
  return V.fail('Invalid boolean cast');
};

const integerOf = (num: V.Num): bigint => {
  if (num.kind === 0) return num.v;
  if (num.kind === 1)
    return BigInt(Xsd.canonicalDecimal(BigDecimal.truncate(num.v)).split('.')[0] ?? '0');
  if (!Number.isFinite(num.v)) return V.fail('Cannot cast NaN/INF to integer');
  return BigInt(Math.trunc(num.v));
};

const castInteger = (source: CastSource): Term.Literal => {
  const { target, dtNode, numeric, isBool, boolValue, fromString, lexical } = source;
  const value: bigint = isBool
    ? boolValue
      ? 1n
      : 0n
    : Option.isSome(numeric)
      ? integerOf(numeric.value)
      : fromString && /^[+-]?\d+$/.test(lexical)
        ? BigInt(lexical)
        : V.fail('Invalid integer cast');
  const lit = new Term.Literal(value.toString(), dtNode);
  return Xsd.isValidLexical(target, lit.value) ? lit : V.fail('Integer out of range');
};

const castDecimal = ({ numeric, isBool, boolValue, fromString, lexical }: CastSource) => {
  if (isBool) return V.numLiteral({ kind: 1, v: BigDecimal.fromBigInt(boolValue ? 1n : 0n) });
  if (Option.isSome(numeric)) {
    const value = numeric.value;
    if (value.kind === 0 || value.kind === 1)
      return V.numLiteral({ kind: 1, v: V.toDecimal(value) });
    if (!Number.isFinite(value.v)) return V.fail('Cannot cast NaN/INF to decimal');
    return V.numLiteral({ kind: 1, v: BigDecimal.fromNumberUnsafe(value.v) });
  }
  if (fromString && /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(lexical)) {
    return V.numLiteral({ kind: 1, v: BigDecimal.fromStringUnsafe(lexical.replace(/\.$/, '')) });
  }
  return V.fail('Invalid decimal cast');
};

const floatingOf = (lexical: string): number =>
  lexical === 'INF' || lexical === '+INF'
    ? Infinity
    : lexical === '-INF'
      ? -Infinity
      : Number(lexical);

const castFloating = (source: CastSource): Term.Literal => {
  const { target, numeric, isBool, boolValue, fromString, lexical } = source;
  const kind = target === V.dt.double.value ? 3 : 2;
  const value = isBool
    ? boolValue
      ? 1
      : 0
    : Option.isSome(numeric)
      ? V.toNumber(numeric.value)
      : fromString && Xsd.isValidLexical(target, lexical)
        ? floatingOf(lexical)
        : V.fail('Invalid floating point cast');
  return V.numLiteral({ kind, v: kind === 2 ? Math.fround(value) : value });
};

const castDateTime = ({
  target,
  dtNode,
  l: literal,
  fromString,
  lexical,
}: CastSource): Term.Literal => {
  if (literal.datatype.value === target && Xsd.isValidLexical(target, literal.value))
    return literal;
  if (
    literal.datatype.value === `${V.XSD}date` &&
    Xsd.isValidLexical(literal.datatype.value, literal.value)
  ) {
    // A valid `xsd:date` always matches.
    const match = /^(-?\d+-\d\d-\d\d)(.*)$/.exec(literal.value);
    if (match === null) return V.fail('Invalid date');
    return new Term.Literal(`${match[1]}T00:00:00${match[2]}`, dtNode);
  }
  if (fromString && Xsd.isValidLexical(target, lexical)) return new Term.Literal(lexical, dtNode);
  return V.fail('Invalid dateTime cast');
};

/** Other XSD types: from strings with a valid lexical form, or the same type. */
const castOther = ({
  target,
  dtNode,
  l: literal,
  fromString,
  lexical,
}: CastSource): Term.Literal => {
  if (literal.datatype.value === target) return literal;
  if (fromString && Xsd.isValidLexical(target, lexical)) return new Term.Literal(lexical, dtNode);
  return V.fail(`Invalid cast to ${target}`);
};

const castTo = (target: string, term: Term.Term): Term.Literal => {
  if (target === Term.XSD_STRING) {
    if (Term.isLiteral(term) && term.language !== '')
      return V.fail('Cannot cast a language-tagged string');
    return V.simple(castString(term));
  }
  const literal = literalArg(term);
  if (literal.language !== '') return V.fail('Cannot cast a language-tagged string');
  const isBool =
    literal.datatype.value === V.dt.boolean.value &&
    Xsd.isValidLexical(literal.datatype.value, literal.value);
  const source: CastSource = {
    target,
    dtNode: Term.namedNode(target),
    l: literal,
    numeric: V.numeric(literal),
    isBool,
    boolValue: isBool && (literal.value === 'true' || literal.value === '1'),
    fromString: V.isSimpleString(literal),
    lexical: literal.value.trim(),
  };
  if (target === V.dt.boolean.value) return castBoolean(source);
  if (XSD_INTEGER_TYPES.has(target)) return castInteger(source);
  if (target === V.dt.decimal.value) return castDecimal(source);
  if (target === V.dt.double.value || target === V.dt.float.value) return castFloating(source);
  if (target === V.dt.dateTime.value) return castDateTime(source);
  return castOther(source);
};

const CASTABLE: ReadonlyMap<string, true> = StringMap.setOf([
  Term.XSD_STRING,
  `${V.XSD}boolean`,
  `${V.XSD}decimal`,
  `${V.XSD}float`,
  `${V.XSD}double`,
  `${V.XSD}dateTime`,
  `${V.XSD}date`,
  `${V.XSD}time`,
  ...XSD_INTEGER_TYPE_NAMES,
]);

/**
 * Whether an IRI is an XSD constructor function (cast) supported by this
 * implementation.
 *
 * @since 0.1.0
 * @category casts
 */
export const isCast = (iri: string): boolean => CASTABLE.has(iri);

/**
 * Casts a term to an XSD datatype (`xsd:integer(?x)` etc.). Throws an
 * expression error when the cast is not possible.
 *
 * @since 0.1.0
 * @category casts
 */
export const cast = (datatype: string, term: Term.GroundTerm): Term.Literal => {
  if (Term.isBlankNode(term) || Term.isTriple(term)) return V.fail('Cannot cast');
  if (Term.isNamedNode(term) && datatype !== Term.XSD_STRING) return V.fail('Cannot cast an IRI');
  return castTo(datatype, term);
};

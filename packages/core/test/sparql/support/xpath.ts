/**
 * Evaluates the subset of XPath 3.1 that the QT4 regular expression tests are
 * written in, with `fn:matches` and `fn:replace` bound to SPARQL's `REGEX` and
 * `REPLACE`. An expression outside the subset fails to compile
 * (`Unsupported`).
 */
import * as Array from 'effect/Array';
import * as DateTime from 'effect/DateTime';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { Term } from '@thomasfosterau/effect-rdf';
import * as Bindings from '../../../src/sparql/Bindings.ts';
import * as Functions from '../../../src/sparql/Functions.ts';
import { EvalFailure } from '../../../src/sparql/internal/values.ts';

/** An expression the evaluator does not read. */
class Unsupported extends Schema.TaggedError<Unsupported, { readonly brand: unique symbol }>()(
  'Unsupported',
  {
    message: Schema.String,
  },
) {}

/** An atomic value; every XPath value is a sequence of them. */
type Item = string | number | boolean;
export type Value = ReadonlyArray<Item>;
type Scope = Readonly<Record<string, Value>>;
type Expression = (scope: Scope) => Value;

const unsupported = (message: string): never => {
  throw new Unsupported({ message });
};

const context: Functions.FunctionContext = {
  now: DateTime.toDateUtc(DateTime.makeUnsafe(0)),
  random: () => 0,
  blankNode: () => Term.blankNode(),
};

/** Calls a SPARQL built-in with simple literals; a type error throws `EvalFailure`. */
const sparql = (name: 'REGEX' | 'REPLACE', args: ReadonlyArray<string>): string => {
  const builtIn = Functions.builtIns[name] ?? unsupported(name);
  const result = builtIn(
    args.map((arg) => Term.literal(arg)),
    context,
    Bindings.empty,
  );
  return Term.isLiteral(result) ? result.value : unsupported(`${name} result`);
};

export const matches = (...args: ReadonlyArray<string>): boolean =>
  sparql('REGEX', args) === 'true';

const replace = (...args: ReadonlyArray<string>): string => sparql('REPLACE', args);

/** Runs `evaluate`, catching only a SPARQL type error. */
export const attempt = <A>(evaluate: () => A): Result.Result<A, string> =>
  Result.try({
    try: evaluate,
    catch: (error) => {
      if (error instanceof EvalFailure) return error.message;
      throw error;
    },
  });

const single = (value: Value = []): Item =>
  Array.isReadonlyArrayNonEmpty(value) && value.length === 1
    ? value[0]
    : unsupported('not a single item');

const string = (value: Value = []): string => String(single(value));

const isTrue = (value: Value): boolean => single(value) === true;

const codePoints = (value: Value = []): string => String.fromCodePoint(...value.map(Number));

interface Library {
  readonly [name: string]: (args: ReadonlyArray<Value>) => Value;
}

const FUNCTIONS: Library = {
  matches: (args) => [matches(...args.map(string))],
  replace: (args) => [replace(...args.map(string))],
  concat: (args) => [args.map(string).join('')],
  count: ([value]) => [(value ?? []).length],
  not: ([value]) => [!isTrue(value ?? [])],
  true: () => [true],
  false: () => [false],
  'xs:string': ([value]) => [string(value)],
  'codepoints-to-string': ([value]) => [codePoints(value)],
  'string-to-codepoints': ([value]) =>
    Array.fromIterable(string(value)).map((character) => character.codePointAt(0) ?? 0),
  // The tests split on a literal comma or semicolon. `fn:tokenize` of "" is the empty sequence.
  tokenize: ([value, separator]) => {
    const by = string(separator);
    if (by !== ',' && by !== ';') unsupported('tokenize on a pattern');
    return string(value) === '' ? [] : string(value).split(by);
  },
};

const TOKEN =
  /\s+|\(:.*?:\)|(?<string>"(?:[^"]|"")*"|'(?:[^']|'')*')|(?<number>\d+)|(?<name>\$?[A-Za-z][\w:-]*)|(?<symbol>:=|=>|\|\||[(),!.])|(?<other>.)/gsu;

type Token = { readonly kind: 'string' | 'number' | 'name' | 'symbol' | 'end'; text: string };

interface Entities {
  readonly [name: string]: string;
}

const ENTITIES: Entities = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** Expands the references an XQuery string literal can hold. */
const expandReferences = (text: string): string =>
  text.replace(/&(?:#x([0-9A-Fa-f]+)|#(\d+)|(\w+));/g, (whole, hex, decimal, entity) =>
    hex !== undefined
      ? String.fromCodePoint(Number.parseInt(hex, 16))
      : decimal !== undefined
        ? String.fromCodePoint(Number(decimal))
        : (ENTITIES[entity] ?? whole),
  );

const readToken = (match: RegExpExecArray): ReadonlyArray<Token> => {
  const { string: quoted, number, name, symbol, other } = match.groups ?? {};
  if (other !== undefined) return unsupported(`token ${other} at ${match.index}`);
  if (quoted !== undefined) {
    const quote = quoted.charAt(0);
    const text = quoted.slice(1, -1).replaceAll(quote + quote, quote);
    return [{ kind: 'string', text: expandReferences(text) }];
  }
  if (number !== undefined) return [{ kind: 'number', text: number }];
  if (name !== undefined) return [{ kind: 'name', text: name.replace(/^fn:/, '') }];
  return symbol === undefined ? [] : [{ kind: 'symbol', text: symbol }];
};

const tokenize = (source: string): ReadonlyArray<Token> =>
  Array.fromIterable(source.matchAll(TOKEN)).flatMap(readToken);

class Parser {
  at = 0;
  readonly tokens: ReadonlyArray<Token>;

  constructor(source: string) {
    this.tokens = tokenize(source);
  }

  next(): Token {
    return this.tokens[this.at++] ?? { kind: 'end', text: '' };
  }

  /** Whether the next token is this symbol or keyword, which is then consumed. */
  eat(text: string): boolean {
    const token = this.tokens[this.at];
    if (token === undefined || token.kind === 'string' || token.text !== text) return false;
    this.at++;
    return true;
  }

  expect(text: string): void {
    if (!this.eat(text)) unsupported(`expected ${text} at token ${this.at}`);
  }

  /** One or more of what `parse` reads, with `separator` between. */
  separated(separator: string, parse: () => Expression): ReadonlyArray<Expression> {
    const first = parse();
    return this.eat(separator) ? [first, ...this.separated(separator, parse)] : [first];
  }

  /** `a, b, …` */
  sequence(): Expression {
    const items = this.separated(',', () => this.item());
    return (scope) => items.flatMap((item) => item(scope));
  }

  item(): Expression {
    if (this.eat('every')) {
      const variable = this.next().text;
      this.expect('in');
      const input = this.item();
      this.expect('satisfies');
      const test = this.item();
      return (scope) => [
        input(scope).every((value) => isTrue(test({ ...scope, [variable]: [value] }))),
      ];
    }
    if (this.eat('let')) {
      const variable = this.next().text;
      this.expect(':=');
      const value = this.item();
      this.expect('return');
      const body = this.item();
      return (scope) => body({ ...scope, [variable]: value(scope) });
    }
    const conjuncts = this.separated('and', () => this.concatenation());
    return conjuncts.length === 1 && Predicate.isNotUndefined(conjuncts[0])
      ? conjuncts[0]
      : (scope) => [conjuncts.every((conjunct) => isTrue(conjunct(scope)))];
  }

  /** `a || b` */
  concatenation(): Expression {
    const first = this.map();
    if (!this.eat('||')) return first;
    const rest = this.concatenation();
    return (scope) => [string(first(scope)) + string(rest(scope))];
  }

  /** `value => function(…)` */
  arrow(): Expression {
    const value = this.primary();
    if (!this.eat('=>')) return value;
    const call = this.function(this.next().text);
    const args = this.parenthesised();
    return (scope) => call([value(scope), ...args.map((arg) => arg(scope))]);
  }

  /** The named function (cursor moves past its `(`). */
  function(name: string): (args: ReadonlyArray<Value>) => Value {
    const call = FUNCTIONS[name] ?? unsupported(`function ${name}`);
    this.expect('(');
    return call;
  }

  /** `sequence ! expression` */
  map(): Expression {
    const input = this.arrow();
    if (!this.eat('!')) return input;
    const body = this.primary();
    return (scope) => input(scope).flatMap((value) => body({ ...scope, '.': [value] }));
  }

  /** The arguments of a call or a parenthesised sequence (cursor after the `(`). */
  parenthesised(): ReadonlyArray<Expression> {
    if (this.eat(')')) return [];
    const items = this.separated(',', () => this.item());
    this.expect(')');
    return items;
  }

  primary(): Expression {
    if (this.eat('(')) {
      const items = this.parenthesised();
      return (scope) => items.flatMap((item) => item(scope));
    }
    const { kind, text } = this.next();
    if (kind === 'string') return () => [text];
    if (kind === 'number') return () => [Number(text)];
    if (text === '.' || text.startsWith('$')) {
      return (scope) => scope[text] ?? unsupported(`unbound ${text}`);
    }
    const call = this.function(text);
    const args = this.parenthesised();
    return (scope) => call(args.map((arg) => arg(scope)));
  }
}

/**
 * Compiles an expression, throwing `Unsupported`. Running the result
 * gives its value, or the message of the SPARQL type error it raised.
 */
export const compile = (source: string): (() => Result.Result<Value, string>) => {
  const parser = new Parser(source);
  const expression = parser.sequence();
  if (parser.next().kind !== 'end') unsupported(`trailing input at token ${parser.at}`);
  return () => attempt(() => expression({}));
};

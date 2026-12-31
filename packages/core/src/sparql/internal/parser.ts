/**
 * The SPARQL 1.1 / 1.2 query and update grammar, written with
 * `@thomasfosterau/effect-parse` as a compiled LL(1) grammar over the tokens
 * of `lexer.ts` (whose names are already resolved). It builds the AST
 * directly, expanding every abbreviation and enforcing the static rules of
 * the specification.
 *
 * Three things depend on the order in which the input is read: the labels of
 * generated blank nodes, the scopes of blank node labels, and where
 * aggregates are allowed. They live in a per-parse context, which small
 * hooks (`Parser.make`) update at the points where the reference parser does,
 * and which is reset at the start of every run of the grammar.
 *
 * @internal
 */
import * as Compiler from '@thomasfosterau/effect-parse/Compiler';
import * as ParseError from '@thomasfosterau/effect-parse/ParseError';
import * as Parser from '@thomasfosterau/effect-parse/Parser';
import * as Token from '@thomasfosterau/effect-parse/Token';
import * as Term from '../../Term.ts';
import * as Array from 'effect/Array';
import * as Match from 'effect/Match';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Ast from '../Ast.ts';
import { resolve, type Tok, tokenize } from './lexer.ts';
import * as StringMap from './stringMap.ts';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const rdfType = Term.namedNode(`${RDF}type`);
const rdfFirst = Term.namedNode(`${RDF}first`);
const rdfRest = Term.namedNode(`${RDF}rest`);
const rdfNil = Term.namedNode(`${RDF}nil`);
const rdfReifies = Term.namedNode(`${RDF}reifies`);
const xsdInteger = Term.namedNode(`${XSD}integer`);
const xsdDecimal = Term.namedNode(`${XSD}decimal`);
const xsdDouble = Term.namedNode(`${XSD}double`);
const xsdBoolean = Term.namedNode(`${XSD}boolean`);

/** A syntax or static error, at a character offset. */
export class Failure {
  readonly message: string;
  readonly offset: number;
  constructor(message: string, offset: number) {
    this.message = message;
    this.offset = offset;
  }
}

const fail = (message: string, offset: number): never => {
  throw new Failure(message, offset);
};

type P<A> = Parser.Parser<A, Failure, never, ReadonlyArray<Tok>>;
type Triples = Array<Ast.TriplePattern | Ast.PathPattern>;

/**
 * What a hook sees past the last token: a token no grammar rule matches (its
 * kind is no keyword or punctuation), at the end of the input.
 */
const END: Tok = {
  type: 'END',
  value: '',
  extra: '',
  kind: '',
  start: -1,
  end: -1,
  error: Option.none(),
};

/** The token at `pos`, or `END` past the last one. */
const tokenAt = (tokens: ReadonlyArray<Tok>, pos: number): Tok => tokens[pos] ?? END;

/**
 * A set of token kinds, a native `Map` read by the token predicates (one
 * lookup per token, without an `Option` per lookup).
 */
const kindSet = (kinds: Iterable<string>): ReadonlyMap<string, true> => StringMap.setOf(kinds);

/** Whether a triple-shaped item is a triple pattern (not a path pattern). */
const isTriplePattern = (
  pattern: Ast.TriplePattern | Ast.PathPattern,
): pattern is Ast.TriplePattern => Predicate.isTagged(pattern, 'TriplePattern');

// -----------------------------------------------------------------------------
// Per-parse context
// -----------------------------------------------------------------------------

interface TripleContext {
  /** Whether variables are allowed (false for INSERT/DELETE DATA). */
  readonly variables: boolean;
  /** Whether blank nodes are allowed (false for DELETE templates / data). */
  readonly blankNodes: boolean;
  /** Scope identifier for blank node label checks. */
  readonly scope: number;
  /** Label map to check against. */
  readonly labels: Map<string, number>;
}

/** The context outside every pattern (never read: the grammar sets one first). */
const noContext: TripleContext = {
  variables: true,
  blankNodes: true,
  scope: 0,
  labels: StringMap.empty(),
};

class Context {
  readonly input: string;
  readonly usedLabels: ReadonlyMap<string, true>;
  bnodeCounter = 0;
  scopeCounter = 0;
  opIndex = 0;
  readonly patternLabels = StringMap.empty<number>();
  readonly templateLabels = StringMap.empty<number>();
  aggregatesAllowed = false;
  inAggregate = false;
  /** The aggregate flags saved by `withFlags`, in pairs. */
  readonly flags: Array<boolean> = [];
  /** The triple contexts in force, innermost last. */
  readonly triples: Array<TripleContext> = [];
  /** The last `VERSION` declared. */
  version = Option.none<string>();
  /** Whether the verbs being read are simple predicates, innermost last. */
  readonly verbs: Array<boolean> = [];
  /** The first token of the subject being read. */
  subjectStart: Tok = END;

  constructor(input: string) {
    this.input = input;
    this.usedLabels = StringMap.setOf(
      globalThis.Array.from(input.matchAll(/_:([^\s.;,(){}[\]]+)/g), (match) => match[1] ?? ''),
    );
  }

  get tc(): TripleContext {
    return this.triples[this.triples.length - 1] ?? noContext;
  }

  patternContext(): TripleContext {
    return {
      variables: true,
      blankNodes: true,
      scope: ++this.scopeCounter,
      labels: this.patternLabels,
    };
  }

  freshBlankNode(): Term.BlankNode {
    let label = `g${this.bnodeCounter++}`;
    // Skips the labels the input uses.
    while (this.usedLabels.has(label)) {
      label = `g${this.bnodeCounter++}`;
    }
    return Term.blankNode(label);
  }
}

let ctx: Context = new Context('');
let fresh: () => Context = () => new Context('');

/** Starts a run of the grammar with a new context (the compiled run and any re-run). */
const start: P<void> = Parser.make<void, Failure, never, ReadonlyArray<Tok>>(() => {
  ctx = fresh();
  return undefined;
});

const offsetOf = (target: Tok): number => (target === END ? ctx.input.length : target.start);

/**
 * Runs `transform`, returning a thrown `Failure` (a syntax error found while
 * building) as the failure; any other exception is a defect and propagates.
 */
const catchFailure = <A>(transform: () => A): Result.Result<A, Failure> =>
  Result.try({
    try: transform,
    catch: (cause) => {
      if (cause instanceof Failure) return cause;
      throw cause;
    },
  });

/**
 * A hook: runs `f` on the current token (without consuming it). A `Failure`
 * thrown by `f` is an unrecoverable error.
 */
const hook = <A>(transform: (t: Tok) => A): P<A> =>
  Parser.make<A, Failure, never, ReadonlyArray<Tok>>((state) => {
    try {
      return transform(tokenAt(state.input, state.pos));
    } catch (error) {
      if (error instanceof Failure) return state.failCause('Cut', 'Verify', error);
      throw error;
    }
  });

/**
 * A token parser written as a hook: `f` returns the value for the current
 * token (consumed), or `None` to fail without consuming it.
 */
const take = <A>(label: string, transform: (t: Tok, next: Tok) => Option.Option<A>): P<A> => {
  const expected = [label];
  return Parser.make<A, Failure, never, ReadonlyArray<Tok>>((state) => {
    const inputEntry = state.input[state.pos];
    if (inputEntry === undefined || inputEntry.type === 'ERROR')
      return state.backtrack('Token', expected);
    try {
      const option = transform(inputEntry, tokenAt(state.input, state.pos + 1));
      if (Option.isNone(option)) return state.backtrack('Token', expected);
      state.pos++;
      return option.value;
    } catch (error) {
      if (error instanceof Failure) return state.failCause('Cut', 'Verify', error);
      throw error;
    }
  });
};

/** A `take` result: the token is taken. */
const taken = Option.some(true);
const notTaken = Option.none();

/**
 * Runs `p` with the aggregate flags set (`inAggregate` left alone when
 * `None`), restoring them afterwards.
 */
const withFlags = <A>(
  aggregatesAllowed: boolean,
  inAggregate: Option.Option<boolean>,
  parser: P<A>,
): P<A> =>
  Parser.delimited(
    hook(() => {
      ctx.flags.push(ctx.aggregatesAllowed, ctx.inAggregate);
      ctx.aggregatesAllowed = aggregatesAllowed;
      if (Option.isSome(inAggregate)) ctx.inAggregate = inAggregate.value;
    }),
    parser,
    hook(() => {
      // The flags were pushed in pairs just above.
      ctx.inAggregate = ctx.flags.pop() ?? false;
      ctx.aggregatesAllowed = ctx.flags.pop() ?? false;
    }),
  );

/** Runs `p` in a triple context, restoring the enclosing one afterwards. */
const inContext = <A>(make: () => TripleContext, parser: P<A>): P<A> =>
  Parser.delimited(
    hook(() => {
      ctx.triples.push(make());
    }),
    parser,
    hook(() => {
      ctx.triples.pop();
    }),
  );

// -----------------------------------------------------------------------------
// Token parsers
// -----------------------------------------------------------------------------

const describe = (target: Tok): string =>
  target === END
    ? 'end of input'
    : target.type === 'STRING'
      ? 'string literal'
      : `'${ctx.input.slice(target.start, target.end)}'`;

const unexpected = (target: Tok, expected?: string): never =>
  fail(
    `Unexpected ${describe(target)}${expected !== undefined ? `, expected ${expected}` : ''}`,
    offsetOf(target),
  );

/** The reference parser's "Unexpected …" error at `t` (or the lexer's, at an error token). */
const unexpectedAt = (target: Tok, expected?: string): never =>
  target.type === 'ERROR' ? fail(target.value, target.start) : unexpected(target, expected);

/** Fails with the reference parser's "Unexpected …" message at the current token. */
const unexpectedHere = <A = never>(expected?: string): P<A> =>
  hook((target): A => unexpectedAt(target, expected));

/**
 * A token of the given kind (see `Tok.kind`). A token set rather than a
 * `Parser.make` hook, so the compiler inlines the match instead of calling
 * back into an interpreted step.
 */
const tok = (kind: string): P<Tok> =>
  Token.oneOf<ReadonlyArray<Tok>>((target) => target.kind === kind).pipe(
    Parser.expected(`'${kind}'`),
  );

/** `kind`, or the "Unexpected …, expected …" error. */
const expect = (
  kind: string,
  label = kind === kind.toUpperCase() && /^[A-Z]/.test(kind) ? kind : `'${kind}'`,
): P<Tok> => Parser.alt(tok(kind), unexpectedHere<Tok>(label));

/** Whether the next token is of kind `kind` (consumed if so). */
const eat = (kind: string): P<boolean> => Parser.opt(tok(kind)).pipe(Parser.map(Option.isSome));

/**
 * Whether the next token's kind is one of `kinds` (not consumed). A peeked
 * token set, like `tok`, so the compiler inlines it.
 */
const peekKind = (kinds: ReadonlyArray<string>): P<void> => {
  const set = kindSet(kinds);
  return Parser.peek(Token.oneOf<ReadonlyArray<Tok>>((target) => set.has(target.kind))).pipe(
    Parser.asVoid,
    Parser.expected(kinds.map((kind) => `'${kind}'`).join(' or ')),
  );
};

/** Any token but a lexer error token (consumed). A token set, like `tok`. */
const anyToken: P<Tok> = Token.oneOf<ReadonlyArray<Tok>>((target) => target.type !== 'ERROR').pipe(
  Parser.expected('a token'),
);

/**
 * Chooses a parser by the kind of the next token; when no case matches,
 * `otherwise` (or a failure that consumes nothing).
 */
const select = <A, B = A>(
  cases: ReadonlyArray<readonly [ReadonlyArray<string>, P<A>]>,
  otherwise?: P<B>,
): P<A | B> => {
  // Guarded alternatives rather than `Parser.dispatch`, whose cases the JIT
  // leaves to the (slower) closure backend.
  const seen = MutableHashSet.empty<string>();
  const branches: Array<P<A | B>> = Array.filterMap(cases, ([kinds, parser]) => {
    const own = Array.dedupe(kinds.filter((kind) => !MutableHashSet.has(seen, kind)));
    own.forEach((key) => MutableHashSet.add(seen, key));
    return Array.isArrayNonEmpty(own)
      ? Result.succeed(Parser.preceded(peekKind(own), parser))
      : Result.failVoid;
  });
  if (otherwise !== undefined) branches.push(otherwise);
  return Parser.alt(...branches);
};

/** Whether the next tokens are `left` then `right` (not consumed). */
const peek2 = (left: string, right: string): P<unknown> =>
  Parser.peek(Parser.seq(tok(left), tok(right)));

const nil: P<unknown> = peek2('(', ')');
const anon: P<unknown> = peek2('[', ']');

const iri: P<Term.NamedNode> = take('an IRI', (target) => {
  if (target.type === 'IRI') return Option.some(Term.namedNode(target.value));
  if (target.type === 'PNAME')
    return Option.isSome(target.error)
      ? fail(target.error.value, target.start)
      : Option.some(Term.namedNode(target.value));
  return notTaken;
});

const iriOrError: P<Term.NamedNode> = Parser.alt(iri, unexpectedHere<Term.NamedNode>('an IRI'));

const variable: P<Term.Variable> = take('a variable', (target) =>
  target.type === 'VAR' ? Option.some(Term.variable(target.value)) : notTaken,
);

const variableOrError: P<Term.Variable> = Parser.alt(
  variable,
  unexpectedHere<Term.Variable>('a variable'),
);

/** A variable in a pattern (checked against the triple context). */
const patternVariable: P<Term.Variable> = take('a variable', (target) => {
  if (target.type !== 'VAR') return notTaken;
  if (!ctx.tc.variables) fail('Variables are not allowed here', target.start);
  return Option.some(Term.variable(target.value));
});

const isIri = (target: Tok): boolean => target.type === 'IRI' || target.type === 'PNAME';
const isNumber = (target: Tok): boolean =>
  target.type === 'INTEGER' || target.type === 'DECIMAL' || target.type === 'DOUBLE';

const blankNodeLabel: P<Term.BlankNode> = take('a blank node', (target) => {
  if (target.type !== 'BNODE') return notTaken;
  const tc = ctx.tc;
  if (!tc.blankNodes) fail('Blank nodes are not allowed here', target.start);
  const existing = tc.labels.get(target.value);
  if (existing !== undefined && existing !== tc.scope) {
    fail(`Blank node label _:${target.value} is used in more than one scope`, target.start);
  }
  tc.labels.set(target.value, tc.scope);
  return Option.some(Term.blankNode(target.value));
});

/** A generated blank node in a pattern (checked against the triple context). */
const freshPatternBlankNode: P<Term.BlankNode> = hook((target) => {
  if (!ctx.tc.blankNodes) fail('Blank nodes are not allowed here', offsetOf(target));
  return ctx.freshBlankNode();
});

const string: P<Tok> = take('a string', (target) =>
  target.type === 'STRING' ? Option.some(target) : notTaken,
);

const isDirection = (direction: string): direction is Term.Direction =>
  direction === 'ltr' || direction === 'rtl';

/** A literal's `@tag` suffix, with its `--direction` if any. */
interface LanguageSuffix {
  readonly tag: string;
  readonly direction: Option.Option<Term.Direction>;
}

const rdfLiteral: P<Term.Literal> = Parser.seq(
  string,
  Parser.alt(
    take('a language tag', (target, next): Option.Option<LanguageSuffix> => {
      if (target.type !== 'LANGTAG') return notTaken;
      const tag = target.value;
      const found = tag.indexOf('--');
      if (found === -1) return Option.some({ tag, direction: Option.none() });
      const direction = tag.slice(found + 2).toLowerCase();
      return isDirection(direction)
        ? Option.some({ tag: tag.slice(0, found), direction: Option.some(direction) })
        : fail(`Invalid base direction '${direction}'`, offsetOf(next));
    }),
    Parser.preceded(tok('^^'), iriOrError),
    Parser.succeed(undefined),
  ),
).pipe(
  Parser.map(([state, suffix]): Term.Literal => {
    if (suffix === undefined) return Term.literal(state.value);
    if (suffix instanceof Term.NamedNode) return Term.literal(state.value, suffix);
    return Option.isSome(suffix.direction)
      ? Term.literal(state.value, { language: suffix.tag, direction: suffix.direction.value })
      : Term.literal(state.value, suffix.tag);
  }),
);

const numberLiteral = (target: Tok, sign: string): Term.Literal =>
  Term.literal(
    sign + target.value,
    target.type === 'INTEGER' ? xsdInteger : target.type === 'DECIMAL' ? xsdDecimal : xsdDouble,
  );

const numericLiteral: P<Term.Literal> = take('a number', (target) =>
  isNumber(target) ? Option.some(numberLiteral(target, '')) : notTaken,
);

/** `+` or `-` immediately followed by a number. */
const signedNumber: P<Term.Literal> = Parser.make<Term.Literal, Failure, never, ReadonlyArray<Tok>>(
  (state) => {
    const firstInputEntry = state.input[state.pos];
    const secondInputEntry = state.input[state.pos + 1];
    if (
      firstInputEntry !== undefined &&
      (firstInputEntry.kind === '+' || firstInputEntry.kind === '-') &&
      secondInputEntry !== undefined &&
      secondInputEntry.start === firstInputEntry.end &&
      isNumber(secondInputEntry)
    ) {
      state.pos += 2;
      return numberLiteral(secondInputEntry, firstInputEntry.value);
    }
    return state.backtrack('Token', ['a number']);
  },
);

const booleanLiteral: P<Term.Literal> = take('a boolean', (target) =>
  target.kind === 'TRUE' || target.kind === 'FALSE'
    ? Option.some(Term.literal(target.value.toLowerCase(), xsdBoolean))
    : notTaken,
);

/** `a`, or an IRI. */
const aOrIri: P<Term.NamedNode> = Parser.alt(tok('a').pipe(Parser.as(rdfType)), iriOrError);

// -----------------------------------------------------------------------------
// Data terms
// -----------------------------------------------------------------------------

/** iri | RDFLiteral | NumericLiteral | BooleanLiteral */
const dataTerm: P<Term.NamedNode | Term.Literal> = Parser.alt(
  iri,
  rdfLiteral,
  numericLiteral,
  signedNumber,
  booleanLiteral,
  unexpectedHere<Term.Literal>('an RDF term'),
);

const tripleTermData: P<Term.Triple> = Parser.preceded(
  tok('<<('),
  Parser.seq(
    iriOrError,
    aOrIri,
    Parser.alt(
      Parser.suspend(() => tripleTermData),
      dataTerm,
    ),
    expect(')>>'),
  ),
).pipe(
  Parser.map(([firstNamedNode, secondNamedNode, options]) =>
    Term.triple(firstNamedNode, secondNamedNode, options),
  ),
);

/** A data block value; `None` for `UNDEF`. */
const dataBlockValue: P<Option.Option<Term.GroundTerm>> = Parser.alt(
  tok('UNDEF').pipe(Parser.as(Option.none())),
  Parser.alt(tripleTermData, dataTerm).pipe(Parser.map(Option.some)),
);

const dataBlock: P<Ast.ValuesPattern> = Parser.alt(
  Parser.seq(
    variable,
    Parser.preceded(
      expect('{'),
      Parser.terminated(
        Parser.repeat(Parser.preceded(Parser.not(tok('}')), dataBlockValue)),
        tok('}'),
      ),
    ),
  ).pipe(
    Parser.map(([value, values]) =>
      Ast.values(
        [value],
        values.map((option) => [Option.getOrUndefined(option)]),
      ),
    ),
  ),
  Parser.seq(
    Parser.preceded(
      expect('('),
      Parser.repeat(
        Parser.seq(
          variable,
          hook((target) => target),
        ),
      ).pipe(
        Parser.tryMap((vars) =>
          Option.match(
            // The first variable that an earlier one repeats.
            Array.findFirst(
              vars,
              ([value], index) => vars.findIndex(([item]) => item.value === value.value) < index,
            ),
            {
              onNone: () => Result.succeed(vars.map(([value]) => value)),
              onSome: ([value, next]) =>
                Result.fail(
                  new Failure(`Duplicate variable ?${value.value} in VALUES`, offsetOf(next)),
                ),
            },
          ),
        ),
        Parser.cut,
      ),
    ),
    Parser.preceded(
      Parser.seq(expect(')'), expect('{')),
      Parser.terminated(
        Parser.repeat(
          Parser.preceded(
            Parser.not(tok('}')),
            Parser.seq(
              hook((target) => offsetOf(target)),
              Parser.preceded(
                expect('('),
                Parser.terminated(
                  Parser.repeat(Parser.preceded(Parser.not(tok(')')), dataBlockValue)),
                  anyToken,
                ),
              ),
            ),
          ),
        ),
        expect('}'),
      ),
    ),
  ).pipe(
    Parser.tryMap(([variables, rows]) =>
      Option.match(
        Array.findFirst(rows, ([, row]) => row.length !== variables.length),
        {
          onNone: () =>
            Result.succeed(
              Ast.values(
                variables,
                rows.map(([, row]) => row.map(Option.getOrUndefined)),
              ),
            ),
          onSome: ([at, row]) =>
            Result.fail(
              new Failure(
                `VALUES row has ${row.length} values but ${variables.length} variables`,
                at,
              ),
            ),
        },
      ),
    ),
    Parser.cut,
  ),
);

// -----------------------------------------------------------------------------
// Triples
// -----------------------------------------------------------------------------

interface Node {
  readonly term: Ast.TermPattern;
  /** The triples the node expands to, in the order the reference parser emits them. */
  readonly triples: Triples;
}

const node = (term: Ast.TermPattern, triples: Triples = []): Node => ({ term, triples });

interface Verb {
  readonly predicate: Ast.VarOrIri | Ast.Path;
  readonly simple: boolean;
}

/** `~ r` (and its `{| … |}`), or a `{| … |}` with a generated reifier. */
interface Annotation {
  readonly reifier: Ast.TermPattern;
  readonly block: Option.Option<PropertyList>;
}

interface Obj {
  readonly node: Node;
  readonly annotation: ReadonlyArray<Annotation>;
}

/** A property list as read; `build` expands it once its subject is known. */
type PropertyList = ReadonlyArray<readonly [Verb, ReadonlyArray<Obj>]>;

/** The triples of a property list, in the order the reference parser emits them. */
const build = (subject: Ast.TermPattern, pl: PropertyList, out: Triples = []): Triples => {
  pl.forEach(([verb, objects]) => {
    const predicate = verb.predicate;
    objects.forEach(({ node: options, annotation }) => {
      options.triples.forEach((pattern) => out.push(pattern));
      if (Ast.isPath(predicate)) {
        out.push(Ast.pathPattern(subject, predicate, options.term));
        return;
      }
      out.push(Ast.triplePattern(subject, predicate, options.term));
      if (Array.isReadonlyArrayEmpty(annotation)) return;
      const triple = Term.triple<any, any, any>(subject, predicate, options.term);
      annotation.forEach((value) => {
        out.push(Ast.triplePattern(value.reifier, rdfReifies, triple));
        if (Option.isSome(value.block)) build(value.reifier, value.block.value, out);
      });
    });
  });
  return out;
};

/** The token types that start a triples block on their own. */
const TRIPLES_START = kindSet([
  'VAR',
  'IRI',
  'PNAME',
  'BNODE',
  'STRING',
  'INTEGER',
  'DECIMAL',
  'DOUBLE',
]);

/** Whether a token can start a triples block. A plain branch per type: it runs once per peek. */
const startsTriplesToken = (target: Tok, next: Tok): boolean => {
  if (TRIPLES_START.has(target.type)) return true;
  if (target.type === 'WORD') return target.kind === 'TRUE' || target.kind === 'FALSE';
  if (target.type !== 'PUNCT') return false;
  const value = target.value;
  return (
    value === '(' ||
    value === '[' ||
    value === '<<' ||
    value === '<<(' ||
    ((value === '+' || value === '-') && isNumber(next))
  );
};

const startsTriples: P<unknown> = Parser.peek(
  take('triples', (target, next) => (startsTriplesToken(target, next) ? taken : notTaken)),
);

/** The triples productions, with or without property paths. */
interface TriplesGrammar {
  readonly triplesSameSubject: P<Triples>;
  readonly triplesBlock: P<readonly [Triples, boolean]>;
  readonly triplesTemplate: P<Triples>;
}

const path: P<Ast.Path> = Parser.suspend(() => pathDef);

const triplesGrammar = (paths: boolean): TriplesGrammar => {
  const graphNode: P<Node> = Parser.suspend(() => graphNodeDef);
  const propertyList: P<PropertyList> = Parser.suspend(() => propertyListDef);

  const varOrTerm = (allowNil: boolean): P<Ast.TermPattern> =>
    Parser.alt(
      patternVariable,
      iri,
      blankNodeLabel,
      rdfLiteral,
      numericLiteral,
      booleanLiteral,
      signedNumber,
      ...(allowNil
        ? [Parser.preceded(Parser.seq(nil, anyToken, anyToken), Parser.succeed(rdfNil))]
        : []),
      Parser.preceded(Parser.seq(anon, anyToken, anyToken), freshPatternBlankNode),
      Parser.suspend(() => tripleTerm),
      unexpectedHere<Ast.TermPattern>('an RDF term or variable'),
    );

  const patternPredicate: P<Ast.VarOrIri> = Parser.alt(patternVariable, aOrIri);

  const tripleTermComponent: P<Ast.TermPattern> = Parser.alt(
    Parser.suspend(() => tripleTerm),
    Parser.preceded(
      Parser.peek(Parser.alt(tok('('), tok('<<'), Parser.preceded(Parser.not(anon), tok('[')))),
      unexpectedHere<Ast.TermPattern>(),
    ),
    varOrTerm(false),
  );

  const tripleTerm: P<Ast.TermPattern> = Parser.preceded(
    tok('<<('),
    Parser.seq(tripleTermComponent, patternPredicate, tripleTermComponent, expect(')>>')),
  ).pipe(
    Parser.map(([firstTermPattern, part, secondTermPattern]) =>
      Term.triple<any, any, any>(firstTermPattern, part, secondTermPattern),
    ),
  );

  const reifier: P<Ast.TermPattern> = Parser.preceded(
    tok('~'),
    Parser.alt(
      patternVariable,
      iri,
      blankNodeLabel,
      Parser.preceded(Parser.seq(anon, anyToken, anyToken), freshPatternBlankNode),
      freshPatternBlankNode,
    ),
  );

  const reifiedTriple: P<Node> = Parser.suspend(() => reifiedTripleDef);

  const reifiedTripleComponent: P<Node> = Parser.alt(
    reifiedTriple,
    Parser.suspend(() => tripleTerm).pipe(Parser.map((termPattern) => node(termPattern))),
    Parser.preceded(
      Parser.peek(Parser.alt(tok('('), Parser.preceded(Parser.not(anon), tok('[')))),
      unexpectedHere<Node>(),
    ),
    varOrTerm(false).pipe(Parser.map((termPattern) => node(termPattern))),
  );

  const reifiedTripleDef: P<Node> = Parser.preceded(
    tok('<<'),
    Parser.seq(
      reifiedTripleComponent,
      patternPredicate,
      reifiedTripleComponent,
      Parser.alt(reifier, freshPatternBlankNode),
      expect('>>'),
    ),
  ).pipe(
    Parser.map(([firstNode, part, secondNode, termPattern]) =>
      node(termPattern, [
        ...firstNode.triples,
        ...secondNode.triples,
        Ast.triplePattern(
          termPattern,
          rdfReifies,
          Term.triple<any, any, any>(firstNode.term, part, secondNode.term),
        ),
      ]),
    ),
  );

  const triplesNode: P<Node> = Parser.alt(
    Parser.preceded(
      tok('['),
      Parser.seq(freshPatternBlankNode, Parser.terminated(propertyList, expect(']'))),
    ).pipe(Parser.map(([blankNode, pl]) => node(blankNode, build(blankNode, pl)))),
    Parser.preceded(
      tok('('),
      Parser.seq(
        Parser.terminated(
          Parser.repeat(Parser.preceded(Parser.not(tok(')')), graphNode)),
          anyToken,
        ),
        hook((target) => target),
      ),
    ).pipe(
      Parser.map(([items, target]) => {
        if (!Array.isArrayNonEmpty(items)) return node(rdfNil);
        if (!ctx.tc.blankNodes) fail('Blank nodes are not allowed here', offsetOf(target));
        // Each item with the blank node of its list cell.
        const cells = Array.map(items, (item) => [ctx.freshBlankNode(), item] as const);
        const triples: Triples = [];
        items.forEach((item) => item.triples.forEach((triple) => triples.push(triple)));
        cells.forEach(([cell, item], index) => {
          triples.push(Ast.triplePattern(cell, rdfFirst, item.term));
          triples.push(Ast.triplePattern(cell, rdfRest, cells[index + 1]?.[0] ?? rdfNil));
        });
        return node(cells[0][0], triples);
      }),
    ),
  );

  /** GraphNode / GraphNodePath */
  const graphNodeDef: P<Node> = Parser.alt(
    reifiedTriple,
    Parser.preceded(
      Parser.alt(
        Parser.seq(Parser.not(nil), Parser.peek(tok('('))),
        Parser.seq(Parser.not(anon), Parser.peek(tok('['))),
      ),
      triplesNode,
    ),
    varOrTerm(true).pipe(Parser.map((termPattern) => node(termPattern))),
  );

  const startsVerb: P<unknown> = Parser.peek(
    take('a verb', (target) =>
      target.type === 'VAR' ||
      isIri(target) ||
      target.kind === 'a' ||
      (paths && (target.kind === '^' || target.kind === '!' || target.kind === '('))
        ? taken
        : notTaken,
    ),
  );

  /** A verb; whether it is simple is pushed on `ctx.verbs` until its objects are read. */
  const verb: P<Verb> = Parser.alt(
    Parser.seq(
      patternVariable,
      paths
        ? Parser.preceded(Parser.peek(Parser.alt(tok('/'), tok('|'))), unexpectedHere<void>()).pipe(
            Parser.opt,
          )
        : Parser.succeed(undefined),
    ).pipe(Parser.map(([value]): Verb => ({ predicate: value, simple: true }))),
    paths
      ? path.pipe(
          Parser.map((part): Verb =>
            Predicate.isTagged(part, 'PathLink')
              ? { predicate: part.iri, simple: true }
              : { predicate: part, simple: false },
          ),
        )
      : aOrIri.pipe(Parser.map((predicate): Verb => ({ predicate, simple: true }))),
  ).pipe(
    Parser.map((value) => {
      ctx.verbs.push(value.simple);
      return value;
    }),
  );

  const annotationBlock: P<PropertyList> = Parser.terminated(propertyList, expect('|}'));

  // `~ r` names a reifier and `{| … |}` annotates it (a fresh one if none was named).
  const annotationItem: P<Annotation> = Parser.alt(
    Parser.seq(reifier, Parser.opt(Parser.preceded(tok('{|'), annotationBlock))).pipe(
      Parser.map(([termPattern, block]): Annotation => ({ reifier: termPattern, block })),
    ),
    Parser.preceded(tok('{|'), Parser.seq(freshPatternBlankNode, annotationBlock)).pipe(
      Parser.map(([blankNode, block]): Annotation => ({
        reifier: blankNode,
        block: Option.some(block),
      })),
    ),
  );

  const annotation: P<ReadonlyArray<Annotation>> = Parser.alt(
    Parser.preceded(
      Parser.seq(
        Parser.peek(Parser.alt(tok('~'), tok('{|'))),
        hook((target) => {
          if (!ctx.verbs[ctx.verbs.length - 1]) {
            fail('Reifiers and annotations require a simple predicate', offsetOf(target));
          }
        }),
      ),
      Parser.repeat(annotationItem, { min: 1 }),
    ),
    Parser.succeed([]),
  );

  const objectList: P<ReadonlyArray<Obj>> = Parser.separated(
    Parser.seq(graphNode, annotation).pipe(
      Parser.map(([value, annotations]): Obj => ({ node: value, annotation: annotations })),
    ),
    tok(','),
    { min: 1 },
  );

  const verbObjects: P<readonly [Verb, ReadonlyArray<Obj>]> = Parser.seq(
    verb,
    Parser.terminated(
      objectList,
      hook(() => {
        ctx.verbs.pop();
      }),
    ),
  );

  const propertyListDef: P<PropertyList> = Parser.seq(
    verbObjects,
    Parser.repeat(
      Parser.preceded(
        Parser.repeat(tok(';'), { min: 1 }),
        Parser.preceded(startsVerb, verbObjects),
      ),
    ),
    Parser.opt(Parser.repeat(tok(';'), { min: 1 })),
  ).pipe(Parser.map(([first, rest]) => [first, ...rest]));

  const withProperties = (subject: P<Node>): P<Triples> =>
    Parser.seq(subject, Parser.opt(Parser.preceded(startsVerb, propertyList))).pipe(
      Parser.map(([state, pl]) =>
        Option.isSome(pl) ? build(state.term, pl.value, [...state.triples]) : state.triples,
      ),
    );

  const triplesSameSubject: P<Triples> = Parser.alt(
    withProperties(reifiedTriple),
    Parser.preceded(
      Parser.alt(
        Parser.seq(Parser.not(nil), Parser.peek(tok('('))),
        Parser.seq(Parser.not(anon), Parser.peek(tok('['))),
      ),
      withProperties(triplesNode),
    ),
    Parser.seq(
      hook((target) => {
        ctx.subjectStart = target;
      }),
      varOrTerm(true),
      Parser.alt(
        Parser.preceded(startsVerb, propertyList),
        hook((target): PropertyList =>
          unexpectedAt(target, `a predicate after ${describe(ctx.subjectStart)}`),
        ),
      ),
    ).pipe(Parser.map(([, subject, pl]) => build(subject, pl))),
  );

  /** TriplesBlock: the triples, and whether it ended with a '.' */
  const triplesBlock: P<readonly [Triples, boolean]> = Parser.seq(
    triplesSameSubject,
    Parser.repeat(Parser.preceded(Parser.seq(tok('.'), startsTriples), triplesSameSubject)),
    eat('.'),
  ).pipe(Parser.map(([first, rest, dot]) => [[...first, ...rest.flat()], dot] as const));

  /** TriplesTemplate / ConstructTriples (no paths); stops before `}`. */
  const triplesTemplate: P<Triples> = Parser.opt(
    Parser.preceded(
      Parser.seq(Parser.not(tok('}')), startsTriples),
      Parser.seq(
        triplesSameSubject,
        Parser.repeat(
          Parser.preceded(
            Parser.seq(tok('.'), Parser.not(tok('}')), startsTriples),
            triplesSameSubject,
          ),
        ),
        eat('.'),
      ),
    ),
  ).pipe(
    Parser.map((option) =>
      Option.isNone(option) ? [] : [...option.value[0], ...option.value[1].flat()],
    ),
  );

  return { triplesSameSubject, triplesBlock, triplesTemplate };
};

// -----------------------------------------------------------------------------
// Property paths
// -----------------------------------------------------------------------------

const negatedOne: P<readonly [boolean, Term.NamedNode]> = Parser.seq(eat('^'), aOrIri);

const negated: P<Ast.Path> = Parser.alt(
  Parser.preceded(
    tok('('),
    Parser.terminated(Parser.opt(Parser.separated(negatedOne, tok('|'), { min: 1 })), expect(')')),
  ).pipe(Parser.map((option) => Option.getOrElse(option, () => []))),
  negatedOne.pipe(Parser.map((one) => [one])),
).pipe(
  Parser.map((ones) =>
    Ast.negated(
      ones.filter(([inv]) => !inv).map(([, namedNode]) => namedNode),
      ones.filter(([inv]) => inv).map(([, namedNode]) => namedNode),
    ),
  ),
);

const pathPrimary: P<Ast.Path> = Parser.alt(
  tok('a').pipe(Parser.as(Ast.link(rdfType))),
  iri.pipe(Parser.map((namedNode) => Ast.link(namedNode))),
  Parser.preceded(tok('!'), negated),
  Parser.delimited(tok('('), path, expect(')')),
  unexpectedHere<Ast.Path>('a property path'),
);

const pathElt: P<Ast.Path> = Parser.seq(
  pathPrimary,
  Parser.opt(Parser.alt(tok('?'), tok('*'), tok('+'))),
).pipe(
  Parser.map(([primary, mod]) =>
    Option.isNone(mod)
      ? primary
      : mod.value.kind === '?'
        ? Ast.zeroOrOne(primary)
        : mod.value.kind === '*'
          ? Ast.zeroOrMore(primary)
          : Ast.oneOrMore(primary),
  ),
);

const pathEltOrInverse: P<Ast.Path> = Parser.alt(
  Parser.preceded(tok('^'), pathElt).pipe(Parser.map((part) => Ast.inverse(part))),
  pathElt,
);

const pathSequence: P<Ast.Path> = Parser.separated(pathEltOrInverse, tok('/'), { min: 1 }).pipe(
  Parser.map((ps) => (ps.length === 1 ? ps[0] : Ast.sequence(...ps))),
);

const pathDef: P<Ast.Path> = Parser.separated(pathSequence, tok('|'), { min: 1 }).pipe(
  Parser.map((ps) => (ps.length === 1 ? ps[0] : Ast.alternative(...ps))),
);

// -----------------------------------------------------------------------------
// Expressions
// -----------------------------------------------------------------------------

const expression: P<Ast.Expression> = Parser.suspend(() => expressionDef);
const groupGraphPattern: P<Ast.GroupPattern> = Parser.suspend(() => groupGraphPatternDef);

const AGGREGATES: ReadonlyArray<Ast.AggregateName> = [
  'COUNT',
  'SUM',
  'MIN',
  'MAX',
  'AVG',
  'SAMPLE',
  'GROUP_CONCAT',
];
const AGGREGATE_KINDS = kindSet(AGGREGATES);

const isBuiltInStart = (target: Tok): boolean =>
  target.type === 'WORD' &&
  (Ast.isBuiltInName(target.kind) ||
    AGGREGATE_KINDS.has(target.kind) ||
    target.kind === 'EXISTS' ||
    target.kind === 'NOT');

const startsBuiltIn: P<unknown> = Parser.peek(
  take('a function', (target) => (isBuiltInStart(target) ? taken : notTaken)),
);

const brackettedExpression: P<Ast.Expression> = Parser.delimited(
  expect('('),
  expression,
  expect(')'),
);

const expressionList: P<Array<Ast.Expression>> = Parser.preceded(
  expect('('),
  Parser.alt(
    tok(')').pipe(Parser.as([])),
    Parser.terminated(Parser.separated(expression, tok(','), { min: 1 }), expect(')')),
  ),
);

/** The arguments of a function call, and whether they are DISTINCT. */
const functionArgs: P<readonly [ReadonlyArray<Ast.Expression>, boolean]> = Parser.alt(
  Parser.preceded(Parser.seq(nil, anyToken, anyToken), Parser.succeed([[], false] as const)),
  Parser.preceded(
    expect('('),
    Parser.seq(
      Parser.opt(
        take('DISTINCT', (target) => {
          if (target.kind !== 'DISTINCT') return notTaken;
          if (!ctx.aggregatesAllowed || ctx.inAggregate) {
            fail('DISTINCT is only allowed in aggregate function calls', target.start);
          }
          return taken;
        }),
      ),
      Parser.separated(expression, tok(','), { min: 1 }),
      expect(')'),
    ),
  ).pipe(Parser.map(([distinct, args]) => [args, Option.isSome(distinct)] as const)),
);

const groupGraphPatternInExpression: P<Ast.GroupPattern> = withFlags(
  false,
  Option.some(false),
  groupGraphPattern,
);

/** An aggregate, from its name. */
const aggregate = (name: Ast.AggregateName): P<Ast.Expression> =>
  Parser.preceded(
    hook((target) => {
      if (!ctx.aggregatesAllowed) fail(`Aggregate ${name} is not allowed here`, offsetOf(target));
      if (ctx.inAggregate) fail('Aggregates cannot be nested', offsetOf(target));
    }),
    Parser.seq(
      Parser.preceded(Parser.seq(anyToken, expect('(')), eat('DISTINCT')),
      Parser.preceded(
        hook(() => {
          ctx.inAggregate = true;
        }),
        Parser.alt(
          ...(name === 'COUNT'
            ? [Parser.preceded(tok('*'), expect(')')).pipe(Parser.as<'*'>('*'))]
            : []),
          Parser.seq(
            expression,
            name === 'GROUP_CONCAT'
              ? Parser.opt(
                  Parser.preceded(
                    Parser.seq(tok(';'), expect('SEPARATOR'), expect('=')),
                    Parser.alt(string, unexpectedHere<Tok>('a string')),
                  ),
                )
              : Parser.succeed(Option.none<Tok>()),
            expect(')'),
          ),
        ),
      ),
      hook(() => {
        ctx.inAggregate = false;
      }),
    ),
  ).pipe(
    Parser.map(([distinct, body]) => {
      if (body === '*') return Ast.aggregate('COUNT', '*', { distinct });
      const [entry, sep] = body;
      return Option.isSome(sep)
        ? Ast.aggregate(name, entry, { distinct, separator: sep.value.value })
        : Ast.aggregate(name, entry, { distinct });
    }),
  );

const BUILT_INS = Record.keys(Ast.builtInArity);

/** The built-in a token names (`peekKind(BUILT_INS)` lets only those through). */
const builtInName = (target: Tok): Ast.BuiltInName =>
  Ast.isBuiltInName(target.kind) ? target.kind : unexpected(target, 'a function');

const builtInCall: P<Ast.Expression> = Parser.alt(
  // Built-ins with arguments: the arity is checked against the name.
  Parser.preceded(
    peekKind(BUILT_INS.filter((name) => name !== 'BOUND' && Ast.builtInArity[name][1] > 0)),
    Parser.seq(anyToken, expressionList),
  ).pipe(
    Parser.map(([target, args]) => {
      const name = builtInName(target);
      const [min, max] = Ast.builtInArity[name];
      return args.length < min || args.length > max
        ? fail(`${name} expects ${min === max ? min : `${min} to ${max}`} arguments`, target.start)
        : Ast.operation(name, ...args);
    }),
  ),
  Parser.preceded(
    peekKind(BUILT_INS.filter((name) => Ast.builtInArity[name][1] === 0)),
    Parser.seq(
      anyToken,
      Parser.alt(Parser.seq(nil, anyToken, anyToken), unexpectedHere<void>("'()'")),
    ),
  ).pipe(Parser.map(([target]) => Ast.operation(builtInName(target)))),
  Parser.preceded(
    Parser.seq(tok('BOUND'), expect('(')),
    Parser.terminated(variableOrError, expect(')')),
  ).pipe(Parser.map((value) => Ast.operation('BOUND', value))),
  Parser.preceded(tok('EXISTS'), groupGraphPatternInExpression).pipe(
    Parser.map((groupPattern) => Ast.exists(groupPattern, false)),
  ),
  Parser.preceded(Parser.seq(tok('NOT'), expect('EXISTS')), groupGraphPatternInExpression).pipe(
    Parser.map((groupPattern) => Ast.exists(groupPattern, true)),
  ),
  ...AGGREGATES.map((name) => Parser.preceded(peekKind([name]), aggregate(name))),
);

const exprTripleTerm: P<Ast.Expression> = Parser.preceded(
  tok('<<('),
  Parser.seq(
    Parser.alt(variable, iriOrError),
    Parser.alt(tok('a').pipe(Parser.as(rdfType)), variable, iriOrError),
    Parser.alt(
      Parser.suspend(() => exprTripleTerm),
      variable,
      dataTerm,
    ),
    expect(')>>'),
  ),
).pipe(Parser.map(([state, part, options]) => Term.triple<any, any, any>(state, part, options)));

const primary: P<Ast.Expression> = Parser.alt(
  variable,
  Parser.seq(iri, Parser.opt(Parser.preceded(Parser.peek(tok('(')), functionArgs))).pipe(
    Parser.map(([namedNode, args]): Ast.Expression =>
      Option.isSome(args) ? Ast.functionCall(namedNode, args.value[0], args.value[1]) : namedNode,
    ),
  ),
  rdfLiteral,
  numericLiteral,
  booleanLiteral,
  Parser.preceded(startsBuiltIn, builtInCall),
  Parser.preceded(Parser.peek(tok('(')), brackettedExpression),
  exprTripleTerm,
  unexpectedHere<Ast.Expression>('an expression'),
);

const unary: P<Ast.Expression> = Parser.alt(
  Parser.preceded(
    tok('!'),
    Parser.suspend(() => unary),
  ).pipe(Parser.map((entry) => Ast.operation('!', entry))),
  signedNumber,
  Parser.seq(Parser.alt(tok('+'), tok('-')), primary).pipe(
    Parser.map(([op, entry]) => Ast.operation(op.kind === '+' ? 'UPLUS' : 'UMINUS', entry)),
  ),
  primary,
);

/** Matches the token of an operator, typed as that operator. */
const operator = <O extends Ast.Operator>(value: O): P<O> =>
  tok(value).pipe(Parser.map(() => value));

const leftAssoc = (
  operand: P<Ast.Expression>,
  ops: ReadonlyArray<Ast.Operator>,
): P<Ast.Expression> =>
  Parser.seq(operand, Parser.repeat(Parser.seq(Parser.alt(...ops.map(operator)), operand))).pipe(
    Parser.map(([first, rest]) =>
      rest.reduce((left, [op, right]) => Ast.operation(op, left, right), first),
    ),
  );

const multiplicative = leftAssoc(unary, ['*', '/']);
const additive = leftAssoc(multiplicative, ['+', '-']);

const relational: P<Ast.Expression> = Parser.seq(
  additive,
  Parser.opt(
    Parser.alt(
      Parser.seq(
        Parser.alt(...(['=', '!=', '<', '>', '<=', '>='] as const).map(operator)),
        additive,
      ).pipe(
        Parser.map(
          ([op, right]) =>
            (left: Ast.Expression) =>
              Ast.operation(op, left, right),
        ),
      ),
      Parser.preceded(tok('IN'), expressionList).pipe(
        Parser.map((list) => (left: Ast.Expression) => Ast.operation('IN', left, ...list)),
      ),
      Parser.preceded(Parser.seq(tok('NOT'), tok('IN')), expressionList).pipe(
        Parser.map((list) => (left: Ast.Expression) => Ast.operation('NOT IN', left, ...list)),
      ),
    ),
  ),
).pipe(Parser.map(([left, rest]) => (Option.isSome(rest) ? rest.value(left) : left)));

const conditionalAnd = leftAssoc(relational, ['&&']);
const expressionDef = leftAssoc(conditionalAnd, ['||']);

const constraint: P<Ast.Expression> = Parser.alt(
  Parser.preceded(Parser.peek(tok('(')), brackettedExpression),
  Parser.preceded(startsBuiltIn, builtInCall),
  Parser.seq(
    iri,
    Parser.alt(
      Parser.preceded(Parser.peek(tok('(')), functionArgs),
      unexpectedHere<readonly [ReadonlyArray<Ast.Expression>, boolean]>("'('"),
    ),
  ).pipe(
    Parser.map(([namedNode, [args, distinct]]) => Ast.functionCall(namedNode, args, distinct)),
  ),
  unexpectedHere<Ast.Expression>('a constraint'),
);

/** Whether a constraint (`(`, a built-in, an IRI) starts here. */
const startsConstraint: P<unknown> = Parser.peek(
  take('a constraint', (target) =>
    target.kind === '(' || isBuiltInStart(target) || isIri(target) ? taken : notTaken,
  ),
);

// -----------------------------------------------------------------------------
// Graph patterns
// -----------------------------------------------------------------------------

const patternTriples = triplesGrammar(true);
const templateTriples = triplesGrammar(false);

const varOrIri: P<Ast.VarOrIri> = Parser.alt(variable, iriOrError);

const GPNT = kindSet(['OPTIONAL', 'MINUS', 'GRAPH', 'SERVICE', 'FILTER', 'BIND', 'VALUES']);

const graphPatternNotTriples: P<Ast.Pattern> = select<Ast.Pattern>([
  [
    ['{'],
    Parser.seq(
      groupGraphPattern,
      Parser.repeat(Parser.preceded(tok('UNION'), groupGraphPattern)),
    ).pipe(
      Parser.map(([first, rest]) =>
        Array.isReadonlyArrayEmpty(rest) ? first : Ast.union([first, ...rest]),
      ),
    ),
  ],
  [
    ['OPTIONAL'],
    Parser.preceded(anyToken, groupGraphPattern).pipe(
      Parser.map((groupPattern) => Ast.optional(groupPattern)),
    ),
  ],
  [
    ['MINUS'],
    Parser.preceded(anyToken, groupGraphPattern).pipe(
      Parser.map((groupPattern) => Ast.minus(groupPattern)),
    ),
  ],
  [
    ['GRAPH'],
    Parser.preceded(anyToken, Parser.seq(varOrIri, groupGraphPattern)).pipe(
      Parser.map(([name, groupPattern]) => Ast.graph(name, groupPattern)),
    ),
  ],
  [
    ['SERVICE'],
    Parser.preceded(anyToken, Parser.seq(eat('SILENT'), varOrIri, groupGraphPattern)).pipe(
      Parser.map(([silent, name, groupPattern]) => Ast.service(name, groupPattern, silent)),
    ),
  ],
  [
    ['FILTER'],
    Parser.preceded(anyToken, constraint).pipe(Parser.map((entry) => Ast.filter(entry))),
  ],
  [
    ['BIND'],
    Parser.preceded(
      Parser.seq(anyToken, expect('(')),
      Parser.seq(expression, Parser.preceded(expect('AS'), variableOrError), expect(')')),
    ).pipe(Parser.map(([entry, value]) => Ast.bind(entry, value))),
  ],
  [['VALUES'], Parser.preceded(anyToken, dataBlock)],
]);

const startsGPNT: P<unknown> = Parser.peek(
  take('a graph pattern', (target) =>
    target.kind === '{' || (target.type === 'WORD' && GPNT.has(target.kind)) ? taken : notTaken,
  ),
);

type GroupItem =
  | { readonly _tag: 'Pattern'; readonly pattern: Ast.Pattern; readonly at: number }
  | { readonly _tag: 'Triples'; readonly triples: Triples };

const gpntItem: P<GroupItem> = Parser.preceded(
  startsGPNT,
  Parser.seq(
    hook((target) => offsetOf(target)),
    graphPatternNotTriples,
    eat('.'),
  ),
).pipe(
  Parser.map(([at, pattern]): GroupItem => {
    // After anything but a FILTER, the following triples are in a new BGP scope.
    if (!Predicate.isTagged(pattern, 'Filter')) {
      ctx.triples[ctx.triples.length - 1] = ctx.patternContext();
    }
    return { _tag: 'Pattern', pattern, at };
  }),
);

const isGPNTStart = (target: Tok): boolean =>
  target.type !== 'ERROR' &&
  (target.kind === '{' || (target.type === 'WORD' && GPNT.has(target.kind)));

/** A triples block; one not ended by `.` must be followed by a pattern or `}`. */
const triplesItem: P<GroupItem> = Parser.preceded(
  startsTriples,
  Parser.seq(
    patternTriples.triplesBlock,
    hook((target) => target),
  ),
).pipe(
  Parser.map(([[triples, dot], target]): GroupItem => {
    if (!dot && target.kind !== '}' && !isGPNTStart(target)) unexpectedAt(target, "'.' or '}'");
    return { _tag: 'Triples', triples };
  }),
);

/** The elements of a group, up to its `}` (not consumed). */
const groupItems: P<Array<GroupItem>> = Parser.repeat(
  Parser.preceded(
    Parser.not(tok('}')),
    Parser.alt(gpntItem, triplesItem, unexpectedHere<GroupItem>()),
  ),
);

/**
 * Adds a group item to the patterns read so far; the failure if it is a
 * `BIND` of a variable already in scope.
 */
const addGroupItem = (patterns: Array<Ast.Pattern>, item: GroupItem): Option.Option<Failure> => {
  if (Predicate.isTagged(item, 'Triples')) {
    const last = patterns[patterns.length - 1];
    if (Predicate.isTagged(last, 'Bgp')) {
      patterns[patterns.length - 1] = Ast.bgp([...last.triples, ...item.triples]);
    } else patterns.push(Ast.bgp(item.triples));
    return Option.none();
  }
  const pattern = item.pattern;
  if (Predicate.isTagged(pattern, 'Bind')) {
    const name = pattern.variable.value;
    if (patterns.some((query) => Ast.inScopeVariables(query).includes(name))) {
      return Option.some(new Failure(`BIND variable ?${name} is already in scope`, item.at));
    }
  }
  patterns.push(pattern);
  return Option.none();
};

const assembleGroup = (
  items: ReadonlyArray<GroupItem>,
): Result.Result<Ast.GroupPattern, Failure> => {
  const patterns: Array<Ast.Pattern> = [];
  return Option.match(
    Array.findFirst(items, (item) => addGroupItem(patterns, item)),
    { onNone: () => Result.succeed(Ast.group(patterns)), onSome: Result.fail },
  );
};

const subSelect: P<Ast.GroupPattern> = Parser.suspend(() => subSelectDef);

const groupGraphPatternDef: P<Ast.GroupPattern> = Parser.preceded(
  expect('{'),
  Parser.alt(
    Parser.preceded(Parser.peek(tok('SELECT')), subSelect),
    inContext(() => ctx.patternContext(), Parser.terminated(groupItems, expect('}'))).pipe(
      Parser.tryMap(assembleGroup),
      Parser.cut,
    ),
  ),
);

// -----------------------------------------------------------------------------
// Queries
// -----------------------------------------------------------------------------

interface Prologue {
  readonly value: () => Ast.Prologue;
}

let prologue: Prologue = { value: () => ({ prefixes: {} }) };

/** Skips the prologue (names are resolved by the lexer), recording `VERSION`. */
const prologueDecls: P<void> = Parser.asVoid(
  Parser.repeat(
    select<unknown>([
      [
        ['BASE'],
        Parser.preceded(
          anyToken,
          Parser.alt(
            take('an IRI', (target) => (target.type === 'IRI' ? Option.some(target) : notTaken)),
            unexpectedHere('an IRI'),
          ),
        ),
      ],
      [
        ['PREFIX'],
        Parser.preceded(
          anyToken,
          Parser.seq(
            Parser.alt(
              take('a prefix name', (target) =>
                target.type === 'PNAME' && target.value === '' ? Option.some(target) : notTaken,
              ),
              unexpectedHere('a prefix name'),
            ),
            Parser.alt(
              take('an IRI', (target) => (target.type === 'IRI' ? Option.some(target) : notTaken)),
              unexpectedHere('an IRI'),
            ),
          ),
        ),
      ],
      [
        ['VERSION'],
        Parser.preceded(
          anyToken,
          Parser.alt(
            take('a version string', (target) => {
              if (target.type !== 'STRING' || target.extra === 'long') return notTaken;
              ctx.version = Option.some(target.value);
              return Option.some(target);
            }),
            unexpectedHere('a version string'),
          ),
        ),
      ],
    ]),
  ),
);

type Modifiers = Pick<Ast.QueryBase, 'groupBy' | 'having' | 'orderBy' | 'limit' | 'offset'>;

/** `query` with its dataset clause; an absent clause leaves the member absent. */
const withDataset = <Q extends Ast.QueryBase>(
  query: Q,
  dataset: Option.Option<Ast.DatasetClause>,
): Q => (Option.isNone(dataset) ? query : { ...query, dataset: dataset.value });

const withAggregates = <A>(parser: P<A>): P<A> => withFlags(true, Option.none(), parser);

const groupCondition: P<Ast.GroupCondition> = Parser.alt(
  variable.pipe(Parser.map((value): Ast.GroupCondition => ({ expression: value }))),
  Parser.preceded(
    tok('('),
    Parser.seq(expression, Parser.opt(Parser.preceded(tok('AS'), variableOrError)), expect(')')),
  ).pipe(
    Parser.map(([entry, value]): Ast.GroupCondition =>
      Option.isSome(value) ? { expression: entry, variable: value.value } : { expression: entry },
    ),
  ),
  Parser.preceded(
    Parser.peek(
      take('a constraint', (target) =>
        isBuiltInStart(target) || isIri(target) ? taken : notTaken,
      ),
    ),
    constraint,
  ).pipe(Parser.map((entry): Ast.GroupCondition => ({ expression: entry }))),
);

const orderCondition: P<Ast.OrderCondition> = Parser.alt(
  Parser.seq(
    Parser.alt(tok('ASC'), tok('DESC')),
    Parser.alt(
      Parser.preceded(Parser.peek(tok('(')), brackettedExpression),
      unexpectedHere<Ast.Expression>("'('"),
    ),
  ).pipe(
    Parser.map(([data, entry]): Ast.OrderCondition => ({
      expression: entry,
      descending: data.kind === 'DESC',
    })),
  ),
  variable.pipe(
    Parser.map((value): Ast.OrderCondition => ({ expression: value, descending: false })),
  ),
  Parser.preceded(startsConstraint, constraint).pipe(
    Parser.map((entry): Ast.OrderCondition => ({ expression: entry, descending: false })),
  ),
);

const atLeastOne = <A>(parser: P<A>, label: string): P<Array<A>> =>
  Parser.seq(
    Parser.repeat(parser),
    hook((target) => target),
  ).pipe(
    Parser.tryMap(([items, target]) =>
      Array.isReadonlyArrayEmpty(items)
        ? Result.fail(
            new Failure(
              target.type === 'ERROR'
                ? target.value
                : `Unexpected ${describe(target)}, expected ${label}`,
              offsetOf(target),
            ),
          )
        : Result.succeed(items),
    ),
    Parser.cut,
  );

const integer: P<number> = Parser.alt(
  take('an integer', (target) =>
    target.type === 'INTEGER' ? Option.some(Number(target.value)) : notTaken,
  ),
  unexpectedHere<number>('an integer'),
);

const solutionModifiers: P<Modifiers> = Parser.seq(
  Parser.opt(
    Parser.preceded(
      Parser.seq(tok('GROUP'), expect('BY')),
      atLeastOne(groupCondition, 'a grouping condition'),
    ),
  ),
  Parser.opt(
    Parser.preceded(
      tok('HAVING'),
      Parser.seq(
        withAggregates(Parser.repeat(Parser.preceded(startsConstraint, constraint))),
        hook((target) => target),
      ),
    ).pipe(
      Parser.map(([having, target]) =>
        Array.isReadonlyArrayNonEmpty(having) ? having : unexpectedAt(target, 'a HAVING condition'),
      ),
    ),
  ),
  Parser.opt(
    Parser.preceded(
      Parser.seq(tok('ORDER'), expect('BY')),
      Parser.seq(
        withAggregates(Parser.repeat(orderCondition)),
        hook((target) => target),
      ),
    ).pipe(
      Parser.map(([orderBy, target]) =>
        Array.isReadonlyArrayNonEmpty(orderBy)
          ? orderBy
          : unexpectedAt(target, 'an ORDER BY condition'),
      ),
    ),
  ),
  Parser.alt(
    Parser.seq(
      Parser.preceded(tok('LIMIT'), integer).pipe(Parser.map(Option.some)),
      Parser.opt(Parser.preceded(tok('OFFSET'), integer)),
    ),
    Parser.seq(
      Parser.preceded(tok('OFFSET'), integer).pipe(Parser.map(Option.some)),
      Parser.opt(Parser.preceded(tok('LIMIT'), integer)),
    ).pipe(Parser.map(([offset, limit]) => [limit, offset] as const)),
    Parser.succeed([Option.none<number>(), Option.none<number>()] as const),
  ),
).pipe(
  Parser.map(([groupBy, having, orderBy, [limit, offset]]): Modifiers => {
    const modifiers: Modifiers = {
      groupBy: Option.getOrElse(groupBy, () => []),
      having: Option.getOrElse(having, () => []),
      orderBy: Option.getOrElse(orderBy, () => []),
    };
    const limited = Option.isNone(limit) ? modifiers : { ...modifiers, limit: limit.value };
    return Option.isNone(offset) ? limited : { ...limited, offset: offset.value };
  }),
);

const datasetClauses: P<Option.Option<Ast.DatasetClause>> = Parser.repeat(
  Parser.preceded(tok('FROM'), Parser.seq(eat('NAMED'), iriOrError)),
).pipe(
  Parser.map((clauses) =>
    Array.isReadonlyArrayEmpty(clauses)
      ? Option.none()
      : Option.some({
          default: clauses.filter(([named]) => !named).map(([, namedNode]) => namedNode),
          named: clauses.filter(([named]) => named).map(([, namedNode]) => namedNode),
        }),
  ),
);

const valuesClause: P<Option.Option<Ast.ValuesPattern>> = Parser.opt(
  Parser.preceded(tok('VALUES'), dataBlock),
);

const projectionItem: P<Term.Variable | Ast.Projection> = Parser.alt(
  variable,
  Parser.preceded(
    tok('('),
    Parser.seq(
      withAggregates(expression),
      Parser.preceded(expect('AS'), variableOrError),
      expect(')'),
    ),
  ).pipe(
    Parser.map(([entry, value]): Ast.Projection => ({
      _tag: 'Projection',
      expression: entry,
      variable: value,
    })),
  ),
);

const selectQuery = (sub: boolean): P<Ast.SelectQuery> =>
  Parser.preceded(
    expect('SELECT'),
    Parser.seq(
      Parser.alt(
        tok('DISTINCT').pipe(Parser.as([true, false] as const)),
        tok('REDUCED').pipe(Parser.as([false, true] as const)),
        Parser.succeed([false, false] as const),
      ),
      Parser.alt(
        tok('*').pipe(Parser.as<'*'>('*')),
        atLeastOne(projectionItem, 'a variable, expression or *'),
      ),
      sub ? Parser.succeed(Option.none<Ast.DatasetClause>()) : datasetClauses,
      Parser.preceded(eat('WHERE'), groupGraphPattern),
      solutionModifiers,
    ),
  ).pipe(
    Parser.map(([[distinct, reduced], projection, dataset, where, modifiers]): Ast.SelectQuery =>
      withDataset(
        {
          _tag: 'Select',
          prologue: prologue.value(),
          distinct,
          reduced,
          projection,
          where,
          ...modifiers,
        },
        dataset,
      ),
    ),
  );

// `templateTriples` parses no property paths, so a template's items are all triple patterns.
const constructTemplate: P<Array<Ast.TriplePattern>> = Parser.delimited(
  tok('{'),
  Parser.cut(
    inContext(
      () => ({
        variables: true,
        blankNodes: true,
        scope: ++ctx.scopeCounter,
        labels: ctx.templateLabels,
      }),
      templateTriples.triplesTemplate,
    ),
  ),
  expect('}'),
).pipe(Parser.map((triples) => triples.filter(isTriplePattern)));

const constructQuery: P<Ast.ConstructQuery> = Parser.preceded(
  tok('CONSTRUCT'),
  Parser.alt(
    Parser.seq(
      constructTemplate,
      datasetClauses,
      Parser.preceded(eat('WHERE'), groupGraphPattern),
      solutionModifiers,
    ).pipe(
      Parser.map(([template, dataset, where, modifiers]): Ast.ConstructQuery =>
        withDataset(
          { _tag: 'Construct', prologue: prologue.value(), template, where, ...modifiers },
          dataset,
        ),
      ),
    ),
    Parser.seq(
      datasetClauses,
      Parser.delimited(
        Parser.seq(expect('WHERE'), expect('{')),
        inContext(() => ctx.patternContext(), templateTriples.triplesTemplate),
        expect('}'),
      ),
      solutionModifiers,
    ).pipe(
      Parser.map(([dataset, triples, modifiers]): Ast.ConstructQuery => {
        // `templateTriples` parses no property paths, so the short-form template's items are all
        // triple patterns.
        const template = triples.filter(isTriplePattern);
        return withDataset(
          {
            _tag: 'Construct',
            prologue: prologue.value(),
            template,
            where: Ast.group(Array.isReadonlyArrayNonEmpty(template) ? [Ast.bgp(template)] : []),
            short: true,
            ...modifiers,
          },
          dataset,
        );
      }),
    ),
  ),
);

const describeQuery: P<Ast.DescribeQuery> = Parser.preceded(
  tok('DESCRIBE'),
  Parser.seq(
    Parser.alt(
      tok('*').pipe(Parser.as<'*'>('*')),
      atLeastOne(Parser.alt(variable, iri), 'a variable, IRI or *'),
    ),
    datasetClauses,
    Parser.alt(
      Parser.preceded(
        Parser.peek(Parser.alt(tok('WHERE'), tok('{'))),
        Parser.preceded(eat('WHERE'), groupGraphPattern),
      ),
      Parser.succeed(Ast.group([])),
    ),
    solutionModifiers,
  ),
).pipe(
  Parser.map(([terms, dataset, where, modifiers]): Ast.DescribeQuery =>
    withDataset(
      { _tag: 'Describe', prologue: prologue.value(), terms, where, ...modifiers },
      dataset,
    ),
  ),
);

const askQuery: P<Ast.AskQuery> = Parser.preceded(
  tok('ASK'),
  Parser.seq(datasetClauses, Parser.preceded(eat('WHERE'), groupGraphPattern), solutionModifiers),
).pipe(
  Parser.map(([dataset, where, modifiers]): Ast.AskQuery =>
    withDataset({ _tag: 'Ask', prologue: prologue.value(), where, ...modifiers }, dataset),
  ),
);

const subSelectDef: P<Ast.GroupPattern> = Parser.seq(
  withFlags(false, Option.none(), Parser.seq(selectQuery(true), valuesClause)),
  Parser.preceded(
    expect('}'),
    hook((target) => offsetOf(target)),
  ),
).pipe(
  Parser.map(([[query, values], at]) => {
    const sub = Option.isSome(values) ? { ...query, values: values.value } : query;
    validateSelect(sub, at);
    return Ast.group([Ast.subSelect(sub)]);
  }),
);

// -----------------------------------------------------------------------------
// Static checks
// -----------------------------------------------------------------------------

/** The variable a `GROUP BY` condition binds: its `AS` variable, or the variable it is. */
const groupKey = (group: Ast.GroupCondition): Option.Option<string> =>
  group.variable !== undefined
    ? Option.some(group.variable.value)
    : Term.isVariable(group.expression)
      ? Option.some(group.expression.value)
      : Option.none();

const validateSelect = (query: Ast.SelectQuery, offset: number): void => {
  // Variables introduced by AS must not already be in scope.
  const projection = query.projection;
  if (projection !== '*') {
    const grouped =
      Array.isReadonlyArrayNonEmpty(query.groupBy) ||
      projection.some((part) => !Term.isVariable(part) && Ast.containsAggregate(part.expression));
    // With grouping only the group keys are in scope; otherwise the
    // pattern's variables are.
    const inScope = MutableHashSet.fromIterable(grouped ? [] : Ast.inScopeVariables(query.where));
    Array.forEach(Array.getSomes(query.groupBy.map(groupKey)), (some) =>
      MutableHashSet.add(inScope, some),
    );
    // Variables of a trailing VALUES clause are joined before projection.
    (query.values?.variables ?? []).forEach((value) => MutableHashSet.add(inScope, value.value));
    const seen = MutableHashSet.empty<string>();
    projection.forEach((item) => {
      if (Term.isVariable(item)) {
        MutableHashSet.add(seen, item.value);
        return;
      }
      const name = item.variable.value;
      if (MutableHashSet.has(inScope, name) || MutableHashSet.has(seen, name)) {
        fail(`Variable ?${name} is already in scope`, offset);
      }
      MutableHashSet.add(seen, name);
    });
  }
  validateGrouping(query, offset);
};

const validateGrouping = (query: Ast.Query, offset: number): void => {
  const projectionExprs =
    Predicate.isTagged(query, 'Select') && query.projection !== '*'
      ? query.projection.flatMap((part) => (Term.isVariable(part) ? [] : [part.expression]))
      : [];
  const grouped =
    Array.isReadonlyArrayNonEmpty(query.groupBy) ||
    projectionExprs.some(Ast.containsAggregate) ||
    query.having.some(Ast.containsAggregate) ||
    query.orderBy.some((options) => Ast.containsAggregate(options.expression));
  query.groupBy.forEach((group) => {
    if (Ast.containsAggregate(group.expression))
      fail('Aggregates are not allowed in GROUP BY', offset);
  });
  if (!grouped || !Predicate.isTagged(query, 'Select')) return;
  const projection = query.projection;
  if (projection === '*') {
    fail('SELECT * is not allowed with GROUP BY or aggregates', offset);
    return;
  }
  const allowed = MutableHashSet.fromIterable(
    query.values?.variables.map((value) => value.value) ?? [],
  );
  Array.forEach(Array.getSomes(query.groupBy.map(groupKey)), (some) =>
    MutableHashSet.add(allowed, some),
  );
  const checkVariable = (value: string): void => {
    if (!MutableHashSet.has(allowed, value)) fail(`Variable ?${value} is not grouped`, offset);
  };
  const checkExpr = (entry: Ast.Expression): void => {
    Match.value(entry).pipe(
      Match.tag('Variable', (value) => checkVariable(value.value)),
      Match.tag('Operation', 'FunctionCall', (call) => call.args.forEach(checkExpr)),
      Match.tag('Triple', (triple) => Ast.expressionVariables(triple).forEach(checkVariable)),
      Match.orElse(() => undefined),
    );
  };
  projection.forEach((item) => {
    if (Term.isVariable(item)) checkVariable(item.value);
    else {
      checkExpr(item.expression);
      MutableHashSet.add(allowed, item.variable.value);
    }
  });
};

const checked =
  <A>(transform: (a: A) => void) =>
  (value: A): Result.Result<A, Failure> =>
    catchFailure(() => {
      transform(value);
      return value;
    });

const queryUnit = Compiler.jit(
  Parser.preceded(
    Parser.seq(start, prologueDecls),
    Parser.seq(
      select<Ast.Query>(
        [
          [['SELECT'], selectQuery(false)],
          [['CONSTRUCT'], constructQuery],
          [['DESCRIBE'], describeQuery],
          [['ASK'], askQuery],
        ],
        unexpectedHere<Ast.Query>('SELECT, CONSTRUCT, DESCRIBE or ASK'),
      ),
      valuesClause,
      Parser.alt(Parser.eof, unexpectedHere<void>()),
    ).pipe(
      Parser.map(([query, values]): Ast.Query =>
        Option.isSome(values) ? { ...query, values: values.value } : query,
      ),
      Parser.tryMap(
        checked((query: Ast.Query) => {
          if (Predicate.isTagged(query, 'Select')) validateSelect(query, 0);
          else validateGrouping(query, 0);
        }),
      ),
      Parser.cut,
    ),
  ),
);

// -----------------------------------------------------------------------------
// Updates
// -----------------------------------------------------------------------------

const quadPattern: P<Array<Ast.QuadPattern>> = Parser.delimited(
  expect('{'),
  Parser.repeat(
    Parser.preceded(
      Parser.not(tok('}')),
      Parser.alt(
        Parser.preceded(
          tok('GRAPH'),
          Parser.seq(
            Parser.preceded(
              hook((target) => {
                if (target.type === 'VAR' && !ctx.tc.variables)
                  fail('Variables are not allowed here', target.start);
              }),
              varOrIri,
            ),
            Parser.delimited(expect('{'), templateTriples.triplesTemplate, expect('}')),
            eat('.'),
          ),
        ).pipe(
          // `templateTriples` parses no property paths, so every quad-data item is a triple
          // pattern.
          Parser.map(([group, triples]) =>
            triples
              .filter(isTriplePattern)
              .map((tp) => Ast.quadPattern(tp.subject, tp.predicate, tp.object, group)),
          ),
        ),
        Parser.terminated(
          Parser.preceded(
            Parser.alt(startsTriples, unexpectedHere<void>()),
            templateTriples.triplesTemplate,
          ),
          Parser.alt(
            Parser.peek(Parser.alt(tok('}'), tok('GRAPH'))),
            unexpectedHere<void>("'.' or '}'"),
          ),
        ).pipe(
          Parser.map((triples) =>
            triples
              .filter(isTriplePattern)
              .map((tp) => Ast.quadPattern(tp.subject, tp.predicate, tp.object, Term.defaultGraph)),
          ),
        ),
      ),
    ),
  ),
  expect('}'),
).pipe(Parser.map((lists) => lists.flat()));

const templateContext = (blankNodes: boolean) => (): TripleContext => ({
  variables: true,
  blankNodes,
  scope: ctx.opIndex,
  labels: StringMap.empty(),
});

const quadData = (blankNodes: boolean): P<Array<Term.Quad>> =>
  inContext(
    () => ({ variables: false, blankNodes, scope: ctx.opIndex, labels: ctx.templateLabels }),
    quadPattern,
  ).pipe(
    Parser.map((quads) =>
      quads.map(
        (quad) =>
          new Term.Quad<any, any, any, any>(quad.subject, quad.predicate, quad.object, quad.graph),
      ),
    ),
  );

const usingClauses = Parser.repeat(
  Parser.preceded(tok('USING'), Parser.seq(eat('NAMED'), iriOrError)),
);

const modify = (deleteFirst: boolean): P<Ast.ModifyOperation> =>
  Parser.seq(
    deleteFirst
      ? Parser.seq(
          inContext(templateContext(false), quadPattern),
          Parser.opt(Parser.preceded(tok('INSERT'), inContext(templateContext(true), quadPattern))),
        ).pipe(Parser.map(([del, ins]) => [del, Option.getOrElse(ins, () => [])] as const))
      : inContext(templateContext(true), quadPattern).pipe(Parser.map((ins) => [[], ins] as const)),
    usingClauses,
    Parser.preceded(expect('WHERE'), groupGraphPattern),
  ).pipe(
    Parser.map(([[del, ins], using, where]): Ast.ModifyOperation => {
      const op: Ast.ModifyOperation = { _tag: 'Modify', delete: del, insert: ins, where };
      return Array.isReadonlyArrayEmpty(using)
        ? op
        : {
            ...op,
            using: {
              default: using.filter(([named]) => !named).map(([, namedNode]) => namedNode),
              named: using.filter(([named]) => named).map(([, namedNode]) => namedNode),
            },
          };
    }),
  );

const graphRefAll: P<Ast.GraphTarget> = Parser.alt(
  tok('DEFAULT').pipe(Parser.as<Ast.GraphTarget>({ _tag: 'Default' })),
  tok('NAMED').pipe(Parser.as<Ast.GraphTarget>({ _tag: 'Named' })),
  tok('ALL').pipe(Parser.as<Ast.GraphTarget>({ _tag: 'All' })),
  Parser.preceded(expect('GRAPH'), iriOrError),
);

const graphOrDefault: P<Ast.GraphOrDefault> = Parser.alt(
  tok('DEFAULT').pipe(Parser.as<Ast.GraphOrDefault>(Term.defaultGraph)),
  Parser.preceded(eat('GRAPH'), iriOrError),
);

const update1: P<Ast.UpdateOperation> = select<Ast.UpdateOperation>(
  [
    [
      ['LOAD'],
      Parser.preceded(
        anyToken,
        Parser.seq(
          eat('SILENT'),
          iriOrError,
          Parser.opt(Parser.preceded(Parser.seq(tok('INTO'), expect('GRAPH')), iriOrError)),
        ),
      ).pipe(
        Parser.map(([silent, source, dest]): Ast.UpdateOperation =>
          Option.isSome(dest)
            ? { _tag: 'Load', silent, source, destination: dest.value }
            : { _tag: 'Load', silent, source },
        ),
      ),
    ],
    [
      ['CLEAR', 'DROP'],
      Parser.seq(anyToken, eat('SILENT'), graphRefAll).pipe(
        Parser.map(([value, silent, target]): Ast.UpdateOperation => ({
          _tag: value.kind === 'CLEAR' ? 'Clear' : 'Drop',
          silent,
          target,
        })),
      ),
    ],
    [
      ['CREATE'],
      Parser.preceded(
        anyToken,
        Parser.seq(eat('SILENT'), Parser.preceded(expect('GRAPH'), iriOrError)),
      ).pipe(
        Parser.map(([silent, graph]): Ast.UpdateOperation => ({ _tag: 'Create', silent, graph })),
      ),
    ],
    [
      ['ADD', 'MOVE', 'COPY'],
      Parser.seq(
        anyToken,
        eat('SILENT'),
        graphOrDefault,
        Parser.preceded(expect('TO'), graphOrDefault),
      ).pipe(
        Parser.map(([target, silent, source, destination]): Ast.UpdateOperation => ({
          _tag: target.kind === 'ADD' ? 'Add' : target.kind === 'MOVE' ? 'Move' : 'Copy',
          silent,
          source,
          destination,
        })),
      ),
    ],
    [
      ['INSERT'],
      Parser.preceded(
        anyToken,
        Parser.alt(
          Parser.preceded(tok('DATA'), quadData(true)).pipe(
            Parser.map((quads): Ast.UpdateOperation => ({ _tag: 'InsertData', quads })),
          ),
          modify(false),
        ),
      ),
    ],
    [
      ['DELETE'],
      Parser.preceded(
        anyToken,
        Parser.alt(
          Parser.preceded(tok('DATA'), quadData(false)).pipe(
            Parser.map((quads): Ast.UpdateOperation => ({ _tag: 'DeleteData', quads })),
          ),
          Parser.preceded(
            tok('WHERE'),
            inContext(
              () => ({
                variables: true,
                blankNodes: false,
                scope: ++ctx.scopeCounter,
                labels: ctx.patternLabels,
              }),
              quadPattern,
            ),
          ).pipe(
            Parser.map((patterns): Ast.UpdateOperation => ({ _tag: 'DeleteWhere', patterns })),
          ),
          modify(true),
        ),
      ),
    ],
    [
      ['WITH'],
      Parser.seq(
        Parser.preceded(anyToken, iriOrError),
        Parser.alt(
          Parser.preceded(tok('DELETE'), modify(true)),
          Parser.preceded(expect('INSERT'), modify(false)),
        ),
      ).pipe(
        Parser.map(([namedNode, { _tag, ...rest }]): Ast.UpdateOperation => ({
          _tag,
          with: namedNode,
          ...rest,
        })),
      ),
    ],
  ],
  unexpectedHere<Ast.UpdateOperation>('an update operation'),
);

const update1Indexed: P<Ast.UpdateOperation> = Parser.terminated(
  update1,
  hook(() => {
    ctx.opIndex++;
  }),
);

const updateUnit = Compiler.jit(
  Parser.preceded(
    Parser.seq(start, prologueDecls),
    Parser.terminated(
      Parser.opt(
        Parser.preceded(
          Parser.not(Parser.eof),
          Parser.separated(
            update1Indexed,
            Parser.seq(tok(';'), prologueDecls, Parser.not(Parser.eof)),
            { min: 1 },
          ),
        ),
      ),
      Parser.seq(
        Parser.opt(Parser.seq(tok(';'), prologueDecls)),
        Parser.alt(Parser.eof, unexpectedHere<void>("';'")),
      ),
    ),
  ).pipe(
    Parser.map((ops) =>
      Ast.update(
        Option.getOrElse(ops, () => []),
        prologue.value(),
      ),
    ),
  ),
);

// -----------------------------------------------------------------------------
// Entry points
// -----------------------------------------------------------------------------

const run = <A>(
  grammar: P<A>,
  input: string,
  baseIri: Option.Option<string>,
  prefixes: Readonly<Record<string, string>>,
): Result.Result<A, Failure> => {
  const tokens = tokenize(input);
  const resolved = resolve(tokens, baseIri, prefixes);
  fresh = () => new Context(input);
  ctx = fresh();
  prologue = {
    value: () => {
      const declared: Ast.Prologue = { prefixes: { ...resolved.prefixes } };
      const based = Option.isNone(resolved.base)
        ? declared
        : { ...declared, base: resolved.base.value };
      return Option.isNone(ctx.version) ? based : { ...based, version: ctx.version.value };
    },
  };
  // A `Failure` thrown by the maps that check what they build ends the parse.
  const parsed = catchFailure(() => Parser.parse(grammar, tokens));
  if (Result.isFailure(parsed)) return Result.fail(parsed.failure);
  const result: Result.Result<A, ParseError.ParseError<Failure>> = parsed.success;
  if (Result.isSuccess(result)) return Result.succeed(result.success);
  const error: ParseError.ParseError<Failure> = result.failure;
  if (Option.isSome(error.cause)) return Result.fail(error.cause.value);
  const tokenAtResult = tokenAt(tokens, error.offset);
  if (error.kind === 'TooDeep')
    return Result.fail(new Failure('Nested too deeply', offsetOf(tokenAtResult)));
  if (tokenAtResult.type === 'ERROR')
    return Result.fail(new Failure(tokenAtResult.value, tokenAtResult.start));
  return Result.fail(new Failure(`Unexpected ${describe(tokenAtResult)}`, offsetOf(tokenAtResult)));
};

/** Parses a query against a base IRI (if any) and initial prefixes. */
export const parseQuery = (
  input: string,
  baseIri: Option.Option<string>,
  prefixes: Readonly<Record<string, string>>,
): Result.Result<Ast.Query, Failure> => run(queryUnit, input, baseIri, prefixes);

/** Parses an update request against a base IRI (if any) and initial prefixes. */
export const parseUpdate = (
  input: string,
  baseIri: Option.Option<string>,
  prefixes: Readonly<Record<string, string>>,
): Result.Result<Ast.Update, Failure> => run(updateUnit, input, baseIri, prefixes);

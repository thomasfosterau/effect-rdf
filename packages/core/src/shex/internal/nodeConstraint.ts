/**
 * Node constraint evaluation (`satisfies2`): node kinds, datatypes, XML
 * Schema string and numeric facets, and value sets.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Term from '../../Term.ts';
import * as Xsd from '../../Xsd.ts';
import type * as ShExJ from '../ShExJ.ts';
import * as Regex from '../../internal/regex.ts';

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const XSD_STRING = `${XSD}string`;
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';

const decimalDerived = MutableHashSet.fromIterable(
  [
    'decimal',
    'integer',
    'nonPositiveInteger',
    'negativeInteger',
    'long',
    'int',
    'short',
    'byte',
    'nonNegativeInteger',
    'unsignedLong',
    'unsignedInt',
    'unsignedShort',
    'unsignedByte',
    'positiveInteger',
  ].map((line) => XSD + line),
);

/** The string a string facet applies to. */
const lexicalForm = (term: Term.Term): string =>
  Term.isLiteral(term) || Term.isNamedNode(term) || Term.isBlankNode(term) ? term.value : term.key;

/** The number of code points (a lone surrogate counts as one, as string iteration does). */
const codePointLength = (text: string): number =>
  text.length - (text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);

interface DecimalParts {
  readonly negative: boolean;
  /** Integer digits without leading zeros (may be empty). */
  readonly int: string;
  /** Fraction digits without trailing zeros (may be empty). */
  readonly frac: string;
}

const decimalParts = (lexical: string): Option.Option<DecimalParts> => {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(lexical.trim());
  if (match === null || ((match[2] ?? '') === '' && (match[3] ?? '') === '')) return Option.none();
  const int = (match[2] ?? '').replace(/^0+/, '');
  const frac = (match[3] ?? '').replace(/0+$/, '');
  return Option.some({ negative: match[1] === '-' && (int !== '' || frac !== ''), int, frac });
};

const compareDecimalParts = (left: DecimalParts, right: DecimalParts): number => {
  if (left.negative !== right.negative) return left.negative ? -1 : 1;
  const sign = left.negative ? -1 : 1;
  if (left.int.length !== right.int.length)
    return sign * (left.int.length < right.int.length ? -1 : 1);
  if (left.int !== right.int) return sign * (left.int < right.int ? -1 : 1);
  const len = Math.max(left.frac.length, right.frac.length);
  const fa = left.frac.padEnd(len, '0');
  const fb = right.frac.padEnd(len, '0');
  if (fa === fb) return 0;
  return sign * (fa < fb ? -1 : 1);
};

const numberToDecimalParts = (count: number): Option.Option<DecimalParts> => {
  if (!Number.isFinite(count)) return Option.none();
  const stringText = String(count);
  if (/e/i.test(stringText)) {
    // Expand exponent notation exactly.
    const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(stringText);
    if (match === null) return Option.none();
    const digits = (match[2] ?? '') + (match[3] ?? '');
    const exp = parseInt(match[4] ?? '', 10) - (match[3] ?? '').length;
    const body =
      exp >= 0
        ? digits + '0'.repeat(exp)
        : (() => {
            const padded = digits.padStart(-exp + 1, '0');
            return `${padded.slice(0, exp)}.${padded.slice(exp)}`;
          })();
    return decimalParts(match[1] + body);
  }
  return decimalParts(stringText);
};

/** Numeric value of a literal for comparison, or undefined if not numeric/invalid. */
type Numeric =
  | { readonly kind: 'decimal'; readonly parts: DecimalParts }
  | { readonly kind: 'float'; readonly value: number };

const numericValue = (term: Term.Term): Option.Option<Numeric> => {
  if (!Term.isLiteral(term)) return Option.none();
  const dt = term.datatype.value;
  if (!Xsd.isNumericDatatype(dt) || !Xsd.isValidLexical(dt, term.value)) return Option.none();
  if (MutableHashSet.has(decimalDerived, dt)) {
    return Option.map(decimalParts(term.value), (parts): Numeric => ({ kind: 'decimal', parts }));
  }
  const trimText = term.value.trim();
  const value =
    trimText === 'INF' || trimText === '+INF'
      ? Infinity
      : trimText === '-INF'
        ? -Infinity
        : trimText === 'NaN'
          ? NaN
          : Number(trimText);
  return Option.some({ kind: 'float', value });
};

/** Compares a numeric value with a facet; returns NaN when incomparable. */
const compareWith = (numeric: Numeric, facet: number): number => {
  if (numeric.kind === 'decimal') {
    const { parts } = numeric;
    return Option.match(numberToDecimalParts(facet), {
      onNone: () => (Number.isNaN(facet) ? NaN : facet === Infinity ? -1 : 1),
      onSome: (field) => compareDecimalParts(parts, field),
    });
  }
  if (Number.isNaN(numeric.value) || Number.isNaN(facet)) return NaN;
  return numeric.value < facet ? -1 : numeric.value > facet ? 1 : 0;
};

const lowerEq = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

/** Basic language-range filtering (RFC 4647 §3.3.1). */
const languageMatches = (tag: string, range: string): boolean => {
  if (range === '' || range === '*') return tag !== '';
  const firstLowerCase = tag.toLowerCase();
  const secondLowerCase = range.toLowerCase();
  return firstLowerCase === secondLowerCase || firstLowerCase.startsWith(`${secondLowerCase}-`);
};

const literalEquals = (literal: Term.Literal, objectLiteral: ShExJ.ObjectLiteral): boolean => {
  if (literal.value !== objectLiteral.value) return false;
  if (objectLiteral.language !== undefined)
    return literal.language !== '' && lowerEq(literal.language, objectLiteral.language);
  if (literal.language !== '') return false;
  return literal.datatype.value === (objectLiteral.type ?? XSD_STRING);
};

/**
 * Whether a value is in an IRI or literal stem range: under its stem (any
 * value, for a wildcard) and under none of its exclusions.
 */
const inStemRange = (value: string, range: ShExJ.IriStemRange | ShExJ.LiteralStemRange): boolean =>
  (!Predicate.isString(range.stem) || value.startsWith(range.stem)) &&
  !range.exclusions.some((exclusion) =>
    Predicate.isString(exclusion) ? value === exclusion : value.startsWith(exclusion.stem),
  );

// Built once: `valueMatches` runs it for every value set value a node is checked against.
const stemValueMatches: (
  v: Exclude<ShExJ.ValueSetValue, ShExJ.ObjectValue>,
  n: Term.Term,
) => boolean = Match.fn(
  (value: Exclude<ShExJ.ValueSetValue, ShExJ.ObjectValue>, _n: Term.Term) => value,
).pipe(
  Match.withReturnType<boolean>(),
  Match.when(
    { type: 'IriStem' },
    (iriStem, _v, term) => Term.isNamedNode(term) && term.value.startsWith(iriStem.stem),
  ),
  Match.when(
    { type: 'IriStemRange' },
    (iriStemRange, _v, term) => Term.isNamedNode(term) && inStemRange(term.value, iriStemRange),
  ),
  Match.when(
    { type: 'LiteralStem' },
    (literalStem, _v, term) => Term.isLiteral(term) && term.value.startsWith(literalStem.stem),
  ),
  Match.when(
    { type: 'LiteralStemRange' },
    (literalStemRange, _v, term) =>
      Term.isLiteral(term) && inStemRange(term.value, literalStemRange),
  ),
  Match.when(
    { type: 'Language' },
    (language, _v, term) =>
      Term.isLiteral(term) && term.language !== '' && lowerEq(term.language, language.languageTag),
  ),
  Match.when(
    { type: 'LanguageStem' },
    (languageStem, _v, term) =>
      Term.isLiteral(term) &&
      term.language !== '' &&
      languageMatches(term.language, languageStem.stem),
  ),
  Match.when({ type: 'LanguageStemRange' }, (languageStemRange, _v, term) => {
    if (!Term.isLiteral(term) || term.language === '') return false;
    if (
      Predicate.isString(languageStemRange.stem) &&
      !languageMatches(term.language, languageStemRange.stem)
    )
      return false;
    return !languageStemRange.exclusions.some((exclusion) =>
      Predicate.isString(exclusion)
        ? lowerEq(term.language, exclusion)
        : languageMatches(term.language, exclusion.stem),
    );
  }),
  Match.orElse(() => false),
);

/**
 * Whether a term matches a value set value.
 *
 * @internal
 */
export const valueMatches = (term: Term.Term, valueSetValue: ShExJ.ValueSetValue): boolean => {
  if (Predicate.isString(valueSetValue))
    return Term.isNamedNode(term) && term.value === valueSetValue;
  // A value without `type`, or with a `value`, is an object literal in ShExJ.
  if (!('type' in valueSetValue) || 'value' in valueSetValue)
    return Term.isLiteral(term) && literalEquals(term, valueSetValue);
  return stemValueMatches(valueSetValue, term);
};

const failure = (cond: boolean, message: () => string): Option.Option<string> =>
  cond ? Option.some(message()) : Option.none();

// Built once: `checkNodeConstraint` runs it for every node constraint it evaluates.
const nodeKindFailure = Match.fn((nc: ShExJ.NodeConstraint, _n: Term.Term) => nc.nodeKind).pipe(
  Match.withReturnType<Option.Option<string>>(),
  Match.when('iri', (_kind, _nc, term) =>
    failure(!Term.isNamedNode(term), () => `${term.key} is not an IRI`),
  ),
  Match.when('bnode', (_kind, _nc, term) =>
    failure(!Term.isBlankNode(term), () => `${term.key} is not a blank node`),
  ),
  Match.when('literal', (_kind, _nc, term) =>
    failure(!Term.isLiteral(term), () => `${term.key} is not a literal`),
  ),
  Match.when('nonliteral', (_kind, _nc, term) =>
    failure(!Term.isResource(term), () => `${term.key} is not an IRI or blank node`),
  ),
  Match.orElse(() => Option.none()),
);

/** The numeric range facets: how each reads its limit, and which comparisons it accepts. */
const numericFacets: ReadonlyArray<
  readonly [
    name: string,
    limit: (nc: ShExJ.NodeConstraint) => Option.Option<number>,
    ok: (c: number) => boolean,
  ]
> = [
  ['mininclusive', (nc) => Option.fromUndefinedOr(nc.mininclusive), (code) => code >= 0],
  ['minexclusive', (nc) => Option.fromUndefinedOr(nc.minexclusive), (code) => code > 0],
  ['maxinclusive', (nc) => Option.fromUndefinedOr(nc.maxinclusive), (code) => code <= 0],
  ['maxexclusive', (nc) => Option.fromUndefinedOr(nc.maxexclusive), (code) => code < 0],
];

/** The datatype check of a node constraint with a `datatype`. */
const datatypeFailure = (term: Term.Term, datatype: string): Option.Option<string> => {
  if (!Term.isLiteral(term))
    return Option.some(`${term.key} is not a literal of datatype <${datatype}>`);
  const actual = term.language !== '' ? RDF_LANG_STRING : term.datatype.value;
  if (actual !== datatype && !(term.language !== '' && term.datatype.value === datatype))
    return Option.some(`${term.key} does not have datatype <${datatype}>`);
  return failure(
    term.language === '' &&
      (!Xsd.isValidLexical(datatype, term.value) ||
        ((datatype === `${XSD}float` || datatype === `${XSD}double`) && term.value === '+INF')),
    () => `${term.key} is not a valid <${datatype}>`,
  );
};

/** The string facets (`length`, `minlength`, `maxlength`, `pattern`). */
const stringFacetFailure = (term: Term.Term, nc: ShExJ.NodeConstraint): Option.Option<string> => {
  const lex = lexicalForm(term);
  const len = codePointLength(lex);
  if (nc.length !== undefined && len !== nc.length)
    return Option.some(`${term.key} has length ${len}, expected ${nc.length}`);
  if (nc.minlength !== undefined && len < nc.minlength)
    return Option.some(`${term.key} has length ${len}, expected at least ${nc.minlength}`);
  if (nc.maxlength !== undefined && len > nc.maxlength)
    return Option.some(`${term.key} has length ${len}, expected at most ${nc.maxlength}`);
  if (nc.pattern === undefined) return Option.none();
  const compiled = Regex.compileCached(nc.pattern, 'xpath', nc.flags ?? '');
  if (Result.isFailure(compiled))
    return Option.some(`invalid pattern /${nc.pattern}/: ${compiled.failure}`);
  return failure(
    !Regex.test(compiled.success, lex),
    () => `${term.key} does not match /${nc.pattern}/${nc.flags ?? ''}`,
  );
};

/** The numeric range facets, in order: the first one the node violates. */
const numericFacetFailure = (term: Term.Term, nc: ShExJ.NodeConstraint): Option.Option<string> =>
  Array.findFirst(numericFacets, ([facet, limitOf, ok]) =>
    Option.flatMap(limitOf(nc), (limit) =>
      Option.match(numericValue(term), {
        onNone: () => Option.some(`${term.key} is not numeric (${facet})`),
        onSome: (numeric) =>
          failure(!ok(compareWith(numeric, limit)), () => `${term.key} violates ${facet} ${limit}`),
      }),
    ),
  );

/** The digits facets (`totaldigits`, `fractiondigits`). */
const digitsFailure = (term: Term.Term, nc: ShExJ.NodeConstraint): Option.Option<string> => {
  const parts =
    Term.isLiteral(term) &&
    MutableHashSet.has(decimalDerived, term.datatype.value) &&
    Xsd.isValidLexical(term.datatype.value, term.value)
      ? decimalParts(term.value)
      : Option.none();
  return Option.match(parts, {
    onNone: () => Option.some(`${term.key} is not an xsd:decimal value`),
    onSome: ({ int, frac }) => {
      const total = Math.max(1, int.length + frac.length);
      if (nc.totaldigits !== undefined && total > nc.totaldigits)
        return Option.some(`${term.key} has ${total} digits, expected at most ${nc.totaldigits}`);
      return failure(
        nc.fractiondigits !== undefined && frac.length > nc.fractiondigits,
        () =>
          `${term.key} has ${frac.length} fraction digits, expected at most ${nc.fractiondigits}`,
      );
    },
  });
};

/**
 * Evaluates a node constraint (without its semantic actions): none on
 * success, or the reason it fails.
 *
 * @internal
 */
export const checkNodeConstraint = (
  term: Term.Term,
  nc: ShExJ.NodeConstraint,
): Option.Option<string> => {
  const kindFailure = nodeKindFailure(nc, term);
  if (Option.isSome(kindFailure)) return kindFailure;
  if (nc.datatype !== undefined) {
    const option = datatypeFailure(term, nc.datatype);
    if (Option.isSome(option)) return option;
  }
  if (
    nc.length !== undefined ||
    nc.minlength !== undefined ||
    nc.maxlength !== undefined ||
    nc.pattern !== undefined
  ) {
    const option = stringFacetFailure(term, nc);
    if (Option.isSome(option)) return option;
  }
  const numeric = numericFacetFailure(term, nc);
  if (Option.isSome(numeric)) return numeric;
  if (nc.totaldigits !== undefined || nc.fractiondigits !== undefined) {
    const option = digitsFailure(term, nc);
    if (Option.isSome(option)) return option;
  }
  return failure(
    nc.values !== undefined && !nc.values.some((value) => valueMatches(term, value)),
    () => `${term.key} is not in the value set`,
  );
};

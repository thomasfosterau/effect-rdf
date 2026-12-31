/**
 * The ShEx compact syntax (ShExC): a hand-written parser producing ShExJ and
 * a printer from ShExJ back to ShExC.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as HashMap from 'effect/HashMap';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Iri from '../Iri.ts';
import * as PrefixMap from '../PrefixMap.ts';
import * as Term from '../Term.ts';
import { RdfParseError } from '../Serialization.ts';
import { lineColumn } from './internal/lexer.ts';
import { parseShExC } from './internal/shexcParser.ts';
import type * as ShExJ from './ShExJ.ts';
import * as Predicate from 'effect/Predicate';

/**
 * @since 0.1.0
 * @category models
 */
export interface ParseOptions {
  /** The base IRI against which relative IRIs are resolved. */
  readonly baseIri?: string;
  /** Prefixes available before any `PREFIX` declaration. */
  readonly prefixes?: Readonly<Record<string, string>> | PrefixMap.PrefixMap;
}

/**
 * The result of parsing a ShExC document with its metadata.
 *
 * @since 0.1.0
 * @category models
 */
export interface ParseResult {
  readonly schema: ShExJ.Schema;
  /** The prefixes in scope at the end of the document. */
  readonly prefixes: PrefixMap.PrefixMap;
  /** The base IRI in effect at the end of the document. */
  readonly baseIri: Option.Option<string>;
}

const isPrefixMap = (
  prefixes: Readonly<Record<string, string>> | PrefixMap.PrefixMap,
): prefixes is PrefixMap.PrefixMap =>
  'prefixes' in prefixes && HashMap.isHashMap(prefixes.prefixes);

const toPrefixMap = (prefixes: ParseOptions['prefixes']): PrefixMap.PrefixMap =>
  prefixes === undefined
    ? PrefixMap.empty
    : isPrefixMap(prefixes)
      ? prefixes
      : PrefixMap.make(prefixes);

/**
 * Parses a ShExC document, returning the schema together with its prefixes
 * and final base IRI.
 *
 * @since 0.1.0
 * @category parsing
 */
export const parseWithMetadata = (
  input: string,
  options: ParseOptions = {},
): Effect.Effect<ParseResult, RdfParseError> =>
  Effect.suspend(() => {
    const result = parseShExC(input, {
      baseIri: Option.fromUndefinedOr(options.baseIri),
      prefixes: toPrefixMap(options.prefixes),
    });
    if (Result.isFailure(result)) {
      const { line, column } = lineColumn(input, result.failure.offset);
      return Effect.fail(
        new RdfParseError({ format: 'ShExC', message: result.failure.message, line, column }),
      );
    }
    return Effect.succeed({
      schema: result.success.schema,
      prefixes: result.success.prefixes,
      baseIri: result.success.baseIri,
    });
  }).pipe(
    Effect.withSpan('ShExC.parse', {
      attributes: { 'rdf.format': 'ShExC', 'rdf.input.length': input.length },
    }),
  );

/**
 * Parses a ShExC document to a ShExJ schema.
 *
 * @since 0.1.0
 * @category parsing
 */
export const parse = (
  input: string,
  options: ParseOptions = {},
): Effect.Effect<ShExJ.Schema, RdfParseError> =>
  Effect.map(parseWithMetadata(input, options), (parseResult) => parseResult.schema);

// -----------------------------------------------------------------------------
// Printer
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category models
 */
export interface PrintOptions {
  /** Prefixes used to abbreviate IRIs (and declared at the top). */
  readonly prefixes?: PrefixMap.PrefixMap;
  /** A base IRI used to relativise IRIs (and declared at the top). */
  readonly baseIri?: string;
  /** Indentation unit. Defaults to two spaces. */
  readonly indent?: string;
}

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

const escapeRegexp = (text: string): string =>
  text.replace(/\//g, '\\/').replace(/\n/g, '\\n').replace(/\r/g, '\\r');

const escapeCode = (text: string): string => text.replace(/\\/g, '\\\\').replace(/%/g, '\\%');

const quoteLiteral = (text: string): string => `"${Term.escapeString(text)}"`;

/** A value without a string `type`, or with a `value`, is an object literal in ShExJ. */
const isObjectLiteral = (
  value: Exclude<ShExJ.ValueSetValue, string>,
): value is ShExJ.ObjectLiteral => !Predicate.isString(value.type) || 'value' in value;

class Printer {
  readonly prefixes: PrefixMap.PrefixMap;
  readonly base: Option.Option<string>;
  readonly unit: string;

  constructor(options: PrintOptions) {
    this.prefixes = options.prefixes ?? PrefixMap.empty;
    this.base = Option.fromUndefinedOr(options.baseIri);
    this.unit = options.indent ?? '  ';
  }

  iri(iri: string): string {
    return Option.match(PrefixMap.compact(this.prefixes, iri), {
      onSome: ([prefix, local]) => `${prefix}:${local}`,
      onNone: () =>
        `<${Term.escapeIri(
          Option.getOrElse(
            Option.flatMap(this.base, (base) => Iri.relativize(iri, base)),
            () => iri,
          ),
        )}>`,
    });
  }

  label(label: string): string {
    return label.startsWith('_:') ? label : this.iri(label);
  }

  predicate(path: string): string {
    return path === RDF_TYPE ? 'a' : this.iri(path);
  }

  literal(objectLiteral: ShExJ.ObjectLiteral): string {
    const quoted = `"${Term.escapeString(objectLiteral.value)}"`;
    if (objectLiteral.language !== undefined) return `${quoted}@${objectLiteral.language}`;
    if (objectLiteral.type === undefined || objectLiteral.type === `${XSD}string`) return quoted;
    if (objectLiteral.type === `${XSD}integer` && /^[+-]?\d+$/.test(objectLiteral.value))
      return objectLiteral.value;
    if (objectLiteral.type === `${XSD}decimal` && /^[+-]?\d*\.\d+$/.test(objectLiteral.value))
      return objectLiteral.value;
    if (
      objectLiteral.type === `${XSD}double` &&
      /^[+-]?(\d+\.\d*|\.?\d+)[eE][+-]?\d+$/.test(objectLiteral.value)
    )
      return objectLiteral.value;
    if (
      objectLiteral.type === `${XSD}boolean` &&
      (objectLiteral.value === 'true' || objectLiteral.value === 'false')
    )
      return objectLiteral.value;
    return `${quoted}^^${this.iri(objectLiteral.type)}`;
  }

  objectValue(objectValue: ShExJ.ObjectValue): string {
    return Predicate.isString(objectValue) ? this.iri(objectValue) : this.literal(objectValue);
  }

  semActs(acts: ReadonlyArray<ShExJ.SemAct> = []): string {
    return acts
      .map(
        (act) =>
          ` %${this.iri(act.name)}${act.code === undefined ? '%' : `{${escapeCode(act.code)}%}`}`,
      )
      .join('');
  }

  annotations(annots: ReadonlyArray<ShExJ.Annotation> = []): string {
    return annots
      .map((annot) => ` // ${this.predicate(annot.predicate)} ${this.objectValue(annot.object)}`)
      .join('');
  }

  cardinality(cardinality: ShExJ.Cardinality): string {
    const min = cardinality.min ?? 1;
    const max = cardinality.max ?? 1;
    if (cardinality.min === undefined && cardinality.max === undefined) return '';
    if (min === 0 && max === -1) return '*';
    if (min === 1 && max === -1) return '+';
    if (min === 0 && max === 1) return '?';
    if (max === -1) return `{${min},}`;
    if (min === max) return `{${min}}`;
    return `{${min},${max}}`;
  }

  valueSetValue(valueSetValue: ShExJ.ValueSetValue): string {
    if (Predicate.isString(valueSetValue)) return this.iri(valueSetValue);
    if (isObjectLiteral(valueSetValue)) return this.literal(valueSetValue);
    return Match.value(valueSetValue).pipe(
      Match.withReturnType<string>(),
      Match.discriminator('type')('IriStem', (member) => `${this.iri(member.stem)}~`),
      Match.discriminator('type')('LiteralStem', (member) => `${quoteLiteral(member.stem)}~`),
      Match.discriminator('type')('Language', (member) => `@${member.languageTag}`),
      Match.discriminator('type')('LanguageStem', (member) =>
        member.stem === '' ? '@~' : `@${member.stem}~`,
      ),
      Match.discriminator('type')(
        'IriStemRange',
        (member) =>
          `${Predicate.isString(member.stem) ? `${this.iri(member.stem)}~` : '.'}${member.exclusions
            .map(
              (exclusion) =>
                ` - ${Predicate.isString(exclusion) ? this.iri(exclusion) : `${this.iri(exclusion.stem)}~`}`,
            )
            .join('')}`,
      ),
      Match.discriminator('type')(
        'LiteralStemRange',
        (member) =>
          `${Predicate.isString(member.stem) ? `${quoteLiteral(member.stem)}~` : '.'}${member.exclusions
            .map(
              (exclusion) =>
                ` - ${Predicate.isString(exclusion) ? quoteLiteral(exclusion) : `${quoteLiteral(exclusion.stem)}~`}`,
            )
            .join('')}`,
      ),
      Match.discriminator('type')(
        'LanguageStemRange',
        (member) =>
          `${Predicate.isString(member.stem) ? (member.stem === '' ? '@~' : `@${member.stem}~`) : '.'}${member.exclusions
            .map(
              (exclusion) =>
                ` - @${Predicate.isString(exclusion) ? exclusion : `${exclusion.stem}~`}`,
            )
            .join('')}`,
      ),
      Match.orElse(() => ''),
    );
  }

  nodeConstraint(nc: ShExJ.NodeConstraint): string {
    const parts: Array<string> = [];
    if (nc.nodeKind !== undefined) parts.push(nc.nodeKind.toUpperCase());
    if (nc.datatype !== undefined) parts.push(this.iri(nc.datatype));
    if (nc.values !== undefined)
      parts.push(`[${nc.values.map((value) => this.valueSetValue(value)).join(' ')}]`);
    if (nc.length !== undefined) parts.push(`LENGTH ${nc.length}`);
    if (nc.minlength !== undefined) parts.push(`MINLENGTH ${nc.minlength}`);
    if (nc.maxlength !== undefined) parts.push(`MAXLENGTH ${nc.maxlength}`);
    if (nc.pattern !== undefined) parts.push(`/${escapeRegexp(nc.pattern)}/${nc.flags ?? ''}`);
    if (nc.mininclusive !== undefined) parts.push(`MININCLUSIVE ${nc.mininclusive}`);
    if (nc.minexclusive !== undefined) parts.push(`MINEXCLUSIVE ${nc.minexclusive}`);
    if (nc.maxinclusive !== undefined) parts.push(`MAXINCLUSIVE ${nc.maxinclusive}`);
    if (nc.maxexclusive !== undefined) parts.push(`MAXEXCLUSIVE ${nc.maxexclusive}`);
    if (nc.totaldigits !== undefined) parts.push(`TOTALDIGITS ${nc.totaldigits}`);
    if (nc.fractiondigits !== undefined) parts.push(`FRACTIONDIGITS ${nc.fractiondigits}`);
    if (Array.isReadonlyArrayEmpty(parts)) parts.push('.');
    return parts.join(' ') + this.annotations(nc.annotations) + this.semActs(nc.semActs);
  }

  /**
   * Prints a shape expression. `inline` forbids annotations and semantic
   * actions at the top level, which are then wrapped in parentheses.
   */
  shapeExpr(shapeExprOrRef: ShExJ.ShapeExprOrRef, indent: string, inline: boolean): string {
    if (Predicate.isString(shapeExprOrRef)) return `@${this.label(shapeExprOrRef)}`;
    return Match.value(shapeExprOrRef).pipe(
      Match.withReturnType<string>(),
      Match.discriminator('type')('ShapeOr', (expr) =>
        expr.shapeExprs.map((shapeExpr) => this.junct(shapeExpr, indent, 'ShapeOr')).join(' OR '),
      ),
      Match.discriminator('type')('ShapeAnd', (expr) =>
        expr.shapeExprs.map((shapeExpr) => this.junct(shapeExpr, indent, 'ShapeAnd')).join(' AND '),
      ),
      Match.discriminator('type')(
        'ShapeNot',
        (expr) => `NOT ${this.junct(expr.shapeExpr, indent, 'ShapeNot')}`,
      ),
      Match.discriminator('type')('NodeConstraint', (expr) => {
        const nodeConstraintText = this.nodeConstraint(expr);
        return inline && (expr.annotations !== undefined || expr.semActs !== undefined)
          ? `(${nodeConstraintText})`
          : nodeConstraintText;
      }),
      Match.discriminator('type')('Shape', (expr) => {
        const shapeText = this.shape(expr, indent);
        return inline && (expr.annotations !== undefined || expr.semActs !== undefined)
          ? `(${shapeText})`
          : shapeText;
      }),
      Match.discriminator('type')('ShapeExternal', () => 'EXTERNAL'),
      Match.exhaustive,
    );
  }

  junct(shapeExprOrRef: ShExJ.ShapeExprOrRef, indent: string, parent: string): string {
    if (Predicate.isString(shapeExprOrRef)) return `@${this.label(shapeExprOrRef)}`;
    const needsParens =
      shapeExprOrRef.type === 'ShapeOr' ||
      (shapeExprOrRef.type === 'ShapeAnd' && parent !== 'ShapeOr') ||
      (shapeExprOrRef.type === 'ShapeNot' && parent === 'ShapeNot') ||
      shapeExprOrRef.type === 'ShapeExternal';
    const shapeExprText = this.shapeExpr(shapeExprOrRef, indent, false);
    return needsParens ? `(${shapeExprText})` : shapeExprText;
  }

  shape(shape: ShExJ.Shape, indent: string): string {
    const head = [
      ...Array.map(shape.extends ?? [], (ext) => `EXTENDS ${this.junct(ext, indent, 'ShapeNot')}`),
      ...(shape.extra === undefined
        ? []
        : [`EXTRA ${shape.extra.map((path) => this.predicate(path)).join(' ')}`]),
      ...(shape.closed === true ? ['CLOSED'] : []),
    ];
    const inner = indent + this.unit;
    const body =
      shape.expression === undefined
        ? '{ }'
        : `{\n${inner}${this.tripleExpr(shape.expression, inner, false)}\n${indent}}`;
    return (
      [...head, body].join(' ') + this.annotations(shape.annotations) + this.semActs(shape.semActs)
    );
  }

  tripleExpr(tripleExprOrRef: ShExJ.TripleExprOrRef, indent: string, nested: boolean): string {
    if (Predicate.isString(tripleExprOrRef)) return `&${this.label(tripleExprOrRef)}`;
    const id = tripleExprOrRef.id !== undefined ? `$${this.label(tripleExprOrRef.id)} ` : '';
    return Match.value(tripleExprOrRef).pipe(
      Match.withReturnType<string>(),
      Match.discriminator('type')('TripleConstraint', (expr) => {
        const value =
          expr.valueExpr === undefined ? '.' : this.shapeExpr(expr.valueExpr, indent, true);
        return `${id}${expr.inverse === true ? '^' : ''}${this.predicate(expr.predicate)} ${value}${this.cardinality(expr)}${this.annotations(expr.annotations)}${this.semActs(expr.semActs)}`;
      }),
      Match.discriminator('type')('EachOf', 'OneOf', (expr) => {
        const sep = expr.type === 'EachOf' ? ` ;\n${indent}` : `\n${indent}| `;
        const inner = indent + this.unit;
        const items = expr.expressions.map((expression) =>
          this.tripleExpr(
            expression,
            inner,
            !Predicate.isString(expression) && expression.type !== 'TripleConstraint',
          ),
        );
        const decorated =
          id !== '' ||
          this.cardinality(expr) !== '' ||
          expr.annotations !== undefined ||
          expr.semActs !== undefined;
        if (!decorated && !nested) return items.join(sep);
        if (!decorated && expr.type === 'EachOf' && nested) return `(${items.join(sep)})`;
        return `${id}(${items.join(sep)})${this.cardinality(expr)}${this.annotations(expr.annotations)}${this.semActs(expr.semActs)}`;
      }),
      Match.exhaustive,
    );
  }

  schema(schema: ShExJ.Schema): string {
    const header = [
      ...Array.fromOption(Option.map(this.base, (base) => `BASE <${Term.escapeIri(base)}>`)),
      ...Array.map(
        PrefixMap.entries(this.prefixes),
        ([path, ns]) => `PREFIX ${path}: <${Term.escapeIri(ns)}>`,
      ),
      ...Array.map(schema.imports ?? [], (imp) => `IMPORT ${this.iri(imp)}`),
    ];
    const out = [
      ...header,
      ...(Array.isReadonlyArrayNonEmpty(header) ? [''] : []),
      ...(schema.startActs === undefined ? [] : [this.semActs(schema.startActs).trim()]),
      ...(schema.start === undefined ? [] : [`start = ${this.shapeExpr(schema.start, '', false)}`]),
      ...Array.map(schema.shapes ?? [], (decl) => this.decl(decl)),
    ];
    return `${out.join('\n')}\n`;
  }

  decl(decl: ShExJ.ShapeDecl): string {
    const head = `${decl.abstract === true ? 'ABSTRACT ' : ''}${this.label(decl.id)}`;
    const restricts = (decl.restricts ?? [])
      .map((shapeExprOrRef) => ` RESTRICTS ${this.junct(shapeExprOrRef, '', 'ShapeNot')}`)
      .join('');
    const body =
      !Predicate.isString(decl.shapeExpr) && decl.shapeExpr.type === 'ShapeExternal'
        ? 'EXTERNAL'
        : Predicate.isString(decl.shapeExpr)
          ? `@${this.label(decl.shapeExpr)}`
          : this.shapeExpr(decl.shapeExpr, '', false);
    return `${head}${restricts} ${body}`;
  }
}

/**
 * Prints a ShExJ schema as ShExC. Parsing the output yields an equivalent
 * schema.
 *
 * @since 0.1.0
 * @category printing
 */
export const print = (schema: ShExJ.Schema, options: PrintOptions = {}): string =>
  new Printer(options).schema(schema);

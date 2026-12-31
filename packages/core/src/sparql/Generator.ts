/**
 * Generates SPARQL text from the AST.
 *
 * The output is designed to round-trip: parsing the generated text yields
 * an AST that generates the same text again. Expressions and property paths
 * are fully parenthesised, IRIs are compacted with the prologue's prefixes
 * where possible, and numeric/boolean literals use the short syntax when
 * their lexical form allows it.
 *
 * Every function throws a `GenerateError` for a term it cannot write without
 * changing the query's meaning: a variable name that is not a SPARQL
 * `VARNAME`, or a literal whose language tag or direction is malformed.
 * Blank-node labels that are not valid SPARQL labels are encoded, as the
 * N-Triples writer does.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Schema from 'effect/Schema';
import * as PrefixMap from '../PrefixMap.ts';
import * as Term from '../Term.ts';
import * as Lexical from '../ntriples/Lexical.ts';
import type * as Ast from './Ast.ts';

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

/**
 * @since 0.1.0
 * @category models
 */
export interface GenerateOptions {
  /**
   * Prefixes used to compact IRIs. Defaults to the prologue of the query or
   * update. Pass an empty object to always print full IRIs.
   */
  readonly prefixes?: Readonly<Record<string, string>>;
  /** Whether to print the prologue (`BASE` / `PREFIX`). Defaults to `true`. */
  readonly prologue?: boolean;
  /** Indentation unit. Defaults to two spaces. */
  readonly indent?: string;
}

/**
 * Thrown for a term the generator cannot write without changing the query's
 * meaning (see the module documentation).
 *
 * @since 0.6.0
 * @category errors
 */
export class GenerateError extends Schema.TaggedError<
  GenerateError,
  { readonly brand: unique symbol }
>()('GenerateError', {
  message: Schema.String,
}) {}

/**
 * Whether a value is a `GenerateError`.
 *
 * @since 0.7.0
 * @category guards
 */
export const isGenerateError: (u: unknown) => u is GenerateError = Schema.is(GenerateError);

class Printer {
  readonly prefixMap: PrefixMap.PrefixMap;
  readonly unit: string;
  constructor(prefixes: Readonly<Record<string, string>>, indent: string) {
    this.prefixMap = PrefixMap.make(prefixes);
    this.unit = indent;
  }

  iri(node: Term.NamedNode): string {
    const option = PrefixMap.compact(this.prefixMap, node);
    if (Option.isSome(option)) {
      const [prefix, local] = option.value;
      // A trailing '.' or a local part starting with a digit is fine for
      // PN_LOCAL; PrefixMap.compact already validated it.
      return `${prefix}:${local}`;
    }
    return `<${Term.escapeIri(node.value)}>`;
  }

  literal(lit: Term.Literal): string {
    const dt = lit.datatype.value;
    const value = lit.value;
    if (lit.language === '') {
      if (dt === `${XSD}integer` && /^[+-]?[0-9]+$/.test(value)) return value;
      if (dt === `${XSD}decimal` && /^[+-]?[0-9]*\.[0-9]+$/.test(value)) return value;
      if (
        dt === `${XSD}double` &&
        /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)[eE][+-]?[0-9]+$/.test(value)
      )
        return value;
      if (dt === `${XSD}boolean` && (value === 'true' || value === 'false')) return value;
    }
    const lexical = `"${Term.escapeString(value)}"`;
    if (!Lexical.isWritableLanguage(lit)) {
      throw new GenerateError({ message: `Invalid language tag or direction in ${lit.key}` });
    }
    if (lit.language !== '') {
      return Option.isNone(lit.direction)
        ? `${lexical}@${lit.language}`
        : `${lexical}@${lit.language}--${lit.direction.value}`;
    }
    if (dt === Term.XSD_STRING) return lexical;
    return `${lexical}^^${this.iri(lit.datatype)}`;
  }

  term(target: Term.Term | Ast.TermPattern): string {
    return Match.value(target).pipe(
      Match.tag('NamedNode', (namedNode) => this.iri(namedNode)),
      Match.tag('BlankNode', (blankNode) => `_:${Lexical.blankNodeLabel(blankNode.value)}`),
      Match.tag('Literal', (literal) => this.literal(literal)),
      Match.tag('Variable', (variable) => {
        if (!Lexical.isVarName(variable.value))
          throw new GenerateError({ message: `Invalid variable name ${variable.key}` });
        return `?${variable.value}`;
      }),
      Match.tag('DefaultGraph', () => 'DEFAULT'),
      Match.tag(
        'Triple',
        (triple) =>
          `<<( ${this.term(triple.subject)} ${this.verb(triple.predicate)} ${this.term(triple.object)} )>>`,
      ),
      Match.exhaustive,
    );
  }

  verb(term: Term.Term): string {
    return Term.isNamedNode(term) && term.value === RDF_TYPE ? 'a' : this.term(term);
  }

  path(path: Ast.Path): string {
    return Match.value(path).pipe(
      Match.tag('PathLink', (pathLink) => this.verb(pathLink.iri)),
      Match.tag('PathInverse', (pathInverse) => `^(${this.path(pathInverse.path)})`),
      Match.tag(
        'PathSequence',
        (pathSequence) => `(${pathSequence.paths.map((item) => this.path(item)).join(' / ')})`,
      ),
      Match.tag(
        'PathAlternative',
        (pathAlternative) =>
          `(${pathAlternative.paths.map((item) => this.path(item)).join(' | ')})`,
      ),
      Match.tag('PathZeroOrMore', (pathZeroOrMore) => `(${this.path(pathZeroOrMore.path)})*`),
      Match.tag('PathOneOrMore', (pathOneOrMore) => `(${this.path(pathOneOrMore.path)})+`),
      Match.tag('PathZeroOrOne', (pathZeroOrOne) => `(${this.path(pathZeroOrOne.path)})?`),
      Match.tag('PathNegated', (pathNegated) => {
        const items = [
          ...pathNegated.iris.map((namedNode) => this.verb(namedNode)),
          ...pathNegated.inverse.map((namedNode) => `^${this.verb(namedNode)}`),
        ];
        return `!(${items.join(' | ')})`;
      }),
      Match.exhaustive,
    );
  }

  // --- expressions ----------------------------------------------------------

  expression(expression: Ast.Expression): string {
    return Match.value(expression).pipe(
      Match.tag('Variable', 'NamedNode', 'Literal', 'BlankNode', 'Triple', (target) =>
        this.term(target),
      ),
      Match.tag(
        'FunctionCall',
        (functionCallExpression) =>
          `${this.iri(functionCallExpression.function)}(${functionCallExpression.distinct ? 'DISTINCT ' : ''}${functionCallExpression.args.map((arg) => this.expression(arg)).join(', ')})`,
      ),
      Match.tag('Aggregate', (aggregateExpression) => {
        const arg =
          aggregateExpression.expression === '*'
            ? '*'
            : this.expression(aggregateExpression.expression);
        const sep =
          aggregateExpression.separator !== undefined
            ? `; SEPARATOR = "${Term.escapeString(aggregateExpression.separator)}"`
            : '';
        return `${aggregateExpression.name}(${aggregateExpression.distinct ? 'DISTINCT ' : ''}${arg}${sep})`;
      }),
      Match.tag(
        'Exists',
        (existsExpression) =>
          `${existsExpression.negated ? 'NOT EXISTS' : 'EXISTS'} ${this.group(existsExpression.pattern, 1)}`,
      ),
      Match.tag('Operation', (operationExpression) => this.operation(operationExpression)),
      Match.exhaustive,
    );
  }

  operation(operationExpression: Ast.OperationExpression): string {
    const args = operationExpression.args.map((arg) => this.expression(arg));
    return Match.value(operationExpression.operator).pipe(
      Match.when(
        Match.is('||', '&&', '=', '!=', '<', '>', '<=', '>=', '+', '-', '*', '/'),
        (operator) => `(${args.join(` ${operator} `)})`,
      ),
      Match.when('!', () => `!(${args[0]})`),
      Match.when('UPLUS', () => `+(${args[0]})`),
      Match.when('UMINUS', () => `-(${args[0]})`),
      Match.when(
        Match.is('IN', 'NOT IN'),
        (operator) => `(${args[0]} ${operator} (${args.slice(1).join(', ')}))`,
      ),
      Match.when('SAMETERM', () => `sameTerm(${args.join(', ')})`),
      Match.orElse((operator) => `${operator}(${args.join(', ')})`),
    );
  }

  // --- patterns -------------------------------------------------------------

  pad(level: number): string {
    return this.unit.repeat(level);
  }

  triple(pattern: Ast.TriplePattern | Ast.PathPattern | Ast.QuadPattern): string {
    const pathText = Predicate.isTagged(pattern, 'PathPattern')
      ? this.path(pattern.path)
      : this.verb(pattern.predicate);
    return `${this.term(pattern.subject)} ${pathText} ${this.term(pattern.object)} .`;
  }

  group(groupPattern: Ast.GroupPattern, level: number): string {
    const [only, ...rest] = groupPattern.patterns;
    if (only === undefined) return '{}';
    if (Array.isReadonlyArrayEmpty(rest) && Predicate.isTagged(only, 'SubSelect')) {
      return `{\n${this.pad(level + 1)}${this.select(only.query, level + 1)}\n${this.pad(level)}}`;
    }
    const lines = groupPattern.patterns.flatMap((pattern) => this.pattern(pattern, level + 1));
    return `{\n${lines.map((line) => this.pad(level + 1) + line).join('\n')}\n${this.pad(level)}}`;
  }

  pattern(pattern: Ast.Pattern, level: number): Array<string> {
    return Match.value(pattern).pipe(
      Match.tag('Bgp', (bgpPattern): Array<string> =>
        bgpPattern.triples.map((triple) => this.triple(triple)),
      ),
      Match.tag('Group', (groupPattern) => [this.group(groupPattern, level)]),
      Match.tag('Optional', (optionalPattern) => [
        `OPTIONAL ${this.group(optionalPattern.pattern, level)}`,
      ]),
      Match.tag('Minus', (minusPattern) => [`MINUS ${this.group(minusPattern.pattern, level)}`]),
      Match.tag('Union', (unionPattern) => [
        unionPattern.patterns
          .map((groupPattern) => this.group(groupPattern, level))
          .join(' UNION '),
      ]),
      Match.tag('Graph', (graphPattern) => [
        `GRAPH ${this.term(graphPattern.name)} ${this.group(graphPattern.pattern, level)}`,
      ]),
      Match.tag('Service', (servicePattern) => [
        `SERVICE ${servicePattern.silent ? 'SILENT ' : ''}${this.term(servicePattern.name)} ${this.group(servicePattern.pattern, level)}`,
      ]),
      Match.tag('Filter', (filterPattern) => [
        `FILTER(${this.expression(filterPattern.expression)})`,
      ]),
      Match.tag('Bind', (bindPattern) => [
        `BIND(${this.expression(bindPattern.expression)} AS ${this.term(bindPattern.variable)})`,
      ]),
      Match.tag('Values', (valuesPattern) => [this.values(valuesPattern)]),
      Match.tag('SubSelect', (subSelectPattern) => [
        `{\n${this.pad(level + 1)}${this.select(subSelectPattern.query, level + 1)}\n${this.pad(level)}}`,
      ]),
      Match.exhaustive,
    );
  }

  values(valuesPattern: Ast.ValuesPattern): string {
    const vars = valuesPattern.variables.map((variable) => this.term(variable)).join(' ');
    const rows = valuesPattern.rows
      .map(
        (row) =>
          `(${row.map((groundTerm) => (groundTerm === undefined ? 'UNDEF' : this.term(groundTerm))).join(' ')})`,
      )
      .join(' ');
    return `VALUES (${vars}) { ${rows} }`;
  }

  // --- queries --------------------------------------------------------------

  /** A dataset clause (`FROM` / `USING`), if the query or update has one. */
  dataset(clause: Option.Option<Ast.DatasetClause>, keyword: 'FROM' | 'USING'): string {
    return Option.match(clause, {
      onNone: () => '',
      onSome: (datasetClause) =>
        [
          ...datasetClause.default.map((namedNode) => `${keyword} ${this.iri(namedNode)}\n`),
          ...datasetClause.named.map((namedNode) => `${keyword} NAMED ${this.iri(namedNode)}\n`),
        ].join(''),
    });
  }

  modifiers(queryBase: Ast.QueryBase): string {
    let out = '';
    if (Array.isReadonlyArrayNonEmpty(queryBase.groupBy)) {
      out += `\nGROUP BY ${queryBase.groupBy
        .map((groupCondition) =>
          groupCondition.variable !== undefined
            ? `(${this.expression(groupCondition.expression)} AS ${this.term(groupCondition.variable)})`
            : groupCondition.expression._tag === 'Variable'
              ? this.term(groupCondition.expression)
              : `(${this.expression(groupCondition.expression)})`,
        )
        .join(' ')}`;
    }
    if (Array.isReadonlyArrayNonEmpty(queryBase.having)) {
      out += `\nHAVING ${queryBase.having.map((h) => `(${this.expression(h)})`).join(' ')}`;
    }
    if (Array.isReadonlyArrayNonEmpty(queryBase.orderBy)) {
      out += `\nORDER BY ${queryBase.orderBy
        .map(
          (orderCondition) =>
            `${orderCondition.descending ? 'DESC' : 'ASC'}(${this.expression(orderCondition.expression)})`,
        )
        .join(' ')}`;
    }
    if (queryBase.limit !== undefined) out += `\nLIMIT ${queryBase.limit}`;
    if (queryBase.offset !== undefined) out += `\nOFFSET ${queryBase.offset}`;
    return out;
  }

  select(selectQuery: Ast.SelectQuery, level: number): string {
    const projection =
      selectQuery.projection === '*'
        ? '*'
        : selectQuery.projection
            .map((part) =>
              Term.isVariable(part)
                ? this.term(part)
                : `(${this.expression(part.expression)} AS ${this.term(part.variable)})`,
            )
            .join(' ');
    const head = `SELECT ${selectQuery.distinct ? 'DISTINCT ' : selectQuery.reduced ? 'REDUCED ' : ''}${projection}`;
    const values = selectQuery.values !== undefined ? `\n${this.values(selectQuery.values)}` : '';
    return `${head}\n${this.dataset(Option.fromUndefinedOr(selectQuery.dataset), 'FROM')}WHERE ${this.group(selectQuery.where, level)}${this.modifiers(selectQuery)}${values}`;
  }

  query(query: Ast.Query): string {
    const values = query.values !== undefined ? `\n${this.values(query.values)}` : '';
    return Match.value(query).pipe(
      Match.tag('Select', (selectQuery) => this.select(selectQuery, 0)),
      Match.tag(
        'Ask',
        (askQuery) =>
          `ASK\n${this.dataset(Option.fromUndefinedOr(askQuery.dataset), 'FROM')}WHERE ${this.group(askQuery.where, 0)}${this.modifiers(askQuery)}${values}`,
      ),
      Match.tag('Construct', (constructQuery) => {
        const template = constructQuery.template
          .map((triplePattern) => `${this.unit}${this.triple(triplePattern)}`)
          .join('\n');
        return `CONSTRUCT {\n${template}${template === '' ? '' : '\n'}}\n${this.dataset(Option.fromUndefinedOr(constructQuery.dataset), 'FROM')}WHERE ${this.group(constructQuery.where, 0)}${this.modifiers(constructQuery)}${values}`;
      }),
      Match.tag('Describe', (describeQuery) => {
        const terms =
          describeQuery.terms === '*'
            ? '*'
            : describeQuery.terms.map((term) => this.term(term)).join(' ');
        return `DESCRIBE ${terms}\n${this.dataset(Option.fromUndefinedOr(describeQuery.dataset), 'FROM')}WHERE ${this.group(describeQuery.where, 0)}${this.modifiers(describeQuery)}${values}`;
      }),
      Match.exhaustive,
    );
  }

  // --- updates --------------------------------------------------------------

  quads(quads: ReadonlyArray<Ast.QuadPattern | Term.Quad>): string {
    // The runs of consecutive quads in the same graph.
    const runs: Array<{
      readonly graph: Ast.QuadPattern['graph'] | Term.Graph;
      readonly quads: Array<Ast.QuadPattern | Term.Quad>;
    }> = [];
    quads.forEach((quad) => {
      const last = runs[runs.length - 1];
      if (last !== undefined && last.graph.key === quad.graph.key) last.quads.push(quad);
      else runs.push({ graph: quad.graph, quads: [quad] });
    });
    const lines = runs.flatMap(({ graph, quads: run }) => {
      const triples = run.map(
        (query) =>
          `${this.term(query.subject)} ${this.verb(query.predicate)} ${this.term(query.object)} .`,
      );
      return Term.isDefaultGraph(graph)
        ? triples.map((triple) => this.unit + triple)
        : [`${this.unit}GRAPH ${this.term(graph)} {`].concat(
            triples.map((triple) => this.unit + this.unit + triple),
            [`${this.unit}}`],
          );
    });
    return Array.isReadonlyArrayEmpty(lines) ? '{}' : `{\n${lines.join('\n')}\n}`;
  }

  graphTarget(graphTarget: Ast.GraphTarget): string {
    return Term.isNamedNode(graphTarget)
      ? `GRAPH ${this.iri(graphTarget)}`
      : graphTarget._tag.toUpperCase();
  }

  graphOrDefault(graphOrDefault: Ast.GraphOrDefault): string {
    return Term.isDefaultGraph(graphOrDefault) ? 'DEFAULT' : `GRAPH ${this.iri(graphOrDefault)}`;
  }

  operationText(op: Ast.UpdateOperation): string {
    return Match.value(op).pipe(
      Match.tag(
        'InsertData',
        (insertDataOperation) => `INSERT DATA ${this.quads(insertDataOperation.quads)}`,
      ),
      Match.tag(
        'DeleteData',
        (deleteDataOperation) => `DELETE DATA ${this.quads(deleteDataOperation.quads)}`,
      ),
      Match.tag(
        'DeleteWhere',
        (deleteWhereOperation) => `DELETE WHERE ${this.quads(deleteWhereOperation.patterns)}`,
      ),
      Match.tag('Modify', (modifyOperation) => {
        let out =
          modifyOperation.with !== undefined ? `WITH ${this.iri(modifyOperation.with)}\n` : '';
        if (
          Array.isReadonlyArrayNonEmpty(modifyOperation.delete) ||
          Array.isReadonlyArrayEmpty(modifyOperation.insert)
        ) {
          out += `DELETE ${this.quads(modifyOperation.delete)}\n`;
        }
        if (Array.isReadonlyArrayNonEmpty(modifyOperation.insert))
          out += `INSERT ${this.quads(modifyOperation.insert)}\n`;
        out += this.dataset(Option.fromUndefinedOr(modifyOperation.using), 'USING');
        return `${out}WHERE ${this.group(modifyOperation.where, 0)}`;
      }),
      Match.tag(
        'Load',
        (loadOperation) =>
          `LOAD ${loadOperation.silent ? 'SILENT ' : ''}${this.iri(loadOperation.source)}${loadOperation.destination !== undefined ? ` INTO GRAPH ${this.iri(loadOperation.destination)}` : ''}`,
      ),
      Match.tag(
        'Clear',
        'Drop',
        (operation) =>
          `${operation._tag.toUpperCase()} ${operation.silent ? 'SILENT ' : ''}${this.graphTarget(operation.target)}`,
      ),
      Match.tag(
        'Create',
        (createOperation) =>
          `CREATE ${createOperation.silent ? 'SILENT ' : ''}GRAPH ${this.iri(createOperation.graph)}`,
      ),
      Match.tag(
        'Add',
        'Move',
        'Copy',
        (transferOperation) =>
          `${transferOperation._tag.toUpperCase()} ${transferOperation.silent ? 'SILENT ' : ''}${this.graphOrDefault(transferOperation.source)} TO ${this.graphOrDefault(transferOperation.destination)}`,
      ),
      Match.exhaustive,
    );
  }
}

const prologueText = (prologue: Ast.Prologue): string =>
  [
    prologue.version !== undefined ? `VERSION "${Term.escapeString(prologue.version)}"\n` : '',
    prologue.base !== undefined ? `BASE <${Term.escapeIri(prologue.base)}>\n` : '',
    ...Record.toEntries(prologue.prefixes).map(
      ([prefix, ns]) => `PREFIX ${prefix}: <${Term.escapeIri(ns)}>\n`,
    ),
  ].join('');

/**
 * Generates SPARQL text for a query or update.
 *
 * @since 0.1.0
 * @category printing
 */
export const print = (ast: Ast.Query | Ast.Update, options?: GenerateOptions): string => {
  const prefixes = options?.prefixes ?? ast.prologue.prefixes;
  const printer = new Printer(prefixes, options?.indent ?? '  ');
  const prologue =
    options?.prologue === false
      ? ''
      : prologueText(
          options?.prefixes !== undefined
            ? { ...ast.prologue, prefixes: options.prefixes }
            : ast.prologue,
        );
  if (Predicate.isTagged(ast, 'Update')) {
    return prologue + ast.operations.map((op) => printer.operationText(op)).join(' ;\n');
  }
  return prologue + printer.query(ast);
};

/**
 * Generates SPARQL text for an expression.
 *
 * @since 0.1.0
 * @category printing
 */
export const printExpression = (
  expression: Ast.Expression,
  prefixes: Readonly<Record<string, string>> = {},
): string => new Printer(prefixes, '  ').expression(expression);

/**
 * Generates SPARQL text for a graph pattern.
 *
 * @since 0.1.0
 * @category printing
 */
export const printPattern = (
  pattern: Ast.Pattern,
  prefixes: Readonly<Record<string, string>> = {},
): string => new Printer(prefixes, '  ').pattern(pattern, 0).join('\n');

/**
 * Generates SPARQL syntax for a term (IRIs are compacted with `prefixes`).
 *
 * @since 0.1.0
 * @category printing
 */
export const printTerm = (
  term: Term.Term,
  prefixes: Readonly<Record<string, string>> = {},
): string => new Printer(prefixes, '  ').term(term);

/**
 * Pretty-printer for the N3 model.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Iri from '../../Iri.ts';
import * as PrefixMap from '../../PrefixMap.ts';
import * as Term from '../../Term.ts';
import { rdf, xsd } from '../../Vocab.ts';
import * as Model from '../Model.ts';
import * as Guards from './guards.ts';
import { isPnChars, isPnCharsBase, isPnCharsU } from './parser.ts';
import { i18n, log, sameAs } from '../Vocab.ts';

/** @internal */
export interface WriterOptions {
  readonly prefixes: PrefixMap.PrefixMap;
  readonly baseIri: Option.Option<string>;
  /** Indentation unit. */
  readonly indent: string;
}

/** Whether a string is a valid `PN_PREFIX` (or empty). */
const isPnPrefix = (text: string): boolean => {
  const cps = globalThis.Array.from(text, codePoint);
  if (!Array.isReadonlyArrayNonEmpty(cps)) return true;
  if (!isPnCharsBase(cps[0])) return false;
  if (cps.length > 1 && cps[cps.length - 1] === 0x2e) return false;
  return cps.slice(1).every((code) => code === 0x2e || isPnChars(code));
};

/** The code point of a character (as `Array.from` splits a string). */
const codePoint = (ch: string): number => ch.codePointAt(0) ?? 0;

/** Whether a string is a valid quick variable name (without `?`). */
const isVarName = (text: string): boolean => {
  const cps = globalThis.Array.from(text, codePoint);
  return Array.isReadonlyArrayNonEmpty(cps) && isPnCharsU(cps[0]) && cps.slice(1).every(isPnChars);
};

const BLANK_LABEL = /^[A-Za-z0-9_](?:[\w.-]*[\w-])?$/;
const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?\d*\.\d+$/;
const DOUBLE = /^[+-]?(?:\d+\.\d*|\.\d+|\d+)[eE][+-]?\d+$/;

interface BlankInfo {
  refs: number;
  predicate: boolean;
  /** The first formula the blank node occurs in. */
  readonly formula: Model.Formula;
  /** Whether it occurs in another formula (object) too. */
  shared: boolean;
}

/** The statements of one subject (or predicate), in order. */
interface Group {
  readonly first: Model.Statement;
  readonly statements: Array<Model.Statement>;
}

/** @internal */
export const write = (root: Model.Formula, options: WriterOptions): string =>
  new Writer(root, options).run();

class Writer {
  private readonly prefixes: PrefixMap.PrefixMap;
  private readonly base: Option.Option<string>;
  private readonly unit: string;
  private readonly usedPrefixes = MutableHashSet.empty<string>();
  private readonly blanks = new Map<string, BlankInfo>();
  private readonly blankLabels = new Map<string, string>();
  private readonly usedLabels = MutableHashSet.empty<string>();
  private readonly varNames = new Map<string, string>();
  /** Subject groups of inlinable blank nodes, per formula. */
  private readonly inlineGroups = new Map<string, Array<Model.Statement>>();
  private readonly inlinable = MutableHashSet.empty<string>();
  private readonly emitted = MutableHashSet.empty<string>();

  private readonly root: Model.Formula;
  constructor(root: Model.Formula, options: WriterOptions) {
    this.root = root;
    this.prefixes = options.prefixes;
    this.base = options.baseIri;
    this.unit = options.indent;
  }

  run(): string {
    this.analyse(this.root);
    this.blanks.forEach((info, label) => {
      if (!info.predicate && info.refs <= 1 && !info.shared) {
        MutableHashSet.add(this.inlinable, label);
      }
    });
    const body = this.formulaBody(this.root, 0);
    const base = Option.match(this.base, {
      onNone: () => '',
      onSome: (iri) => `@base <${Term.escapeIri(iri)}> .\n`,
    });
    const header = Array.reduce(PrefixMap.entries(this.prefixes), base, (acc, [prefix, ns]) =>
      MutableHashSet.has(this.usedPrefixes, prefix)
        ? `${acc}@prefix ${prefix}: <${Term.escapeIri(ns)}> .\n`
        : acc,
    );
    return header === '' ? body : `${header}\n${body}`;
  }

  // ---------------------------------------------------------------------------
  // Analysis
  // ---------------------------------------------------------------------------

  /** The blank node's information, made (in `formula`) on first sight. */
  private info(label: string, formula: Model.Formula): BlankInfo {
    const known = this.blanks.get(label);
    if (known !== undefined) {
      if (known.formula !== formula) known.shared = true;
      return known;
    }
    const info: BlankInfo = { refs: 0, predicate: false, formula, shared: false };
    this.blanks.set(label, info);
    return info;
  }

  private analyse(formula: Model.Formula): void {
    formula.statements.forEach((statement) => {
      this.analyseTerm(statement.subject, formula, 'subject');
      this.analyseTerm(statement.predicate, formula, 'predicate');
      this.analyseTerm(statement.object, formula, 'object');
    });
  }

  // Plain refinements rather than `Match`: `analyseTerm` runs for every term written.
  private analyseTerm(n3Term: Model.N3Term, formula: Model.Formula, position: string): void {
    if (Guards.isBlankNode(n3Term)) {
      const info = this.info(n3Term.value, formula);
      if (position === 'predicate') info.predicate = true;
      else if (position !== 'subject') info.refs++;
    } else if (n3Term instanceof Model.Collection) {
      n3Term.items.forEach((item) => this.analyseTerm(item, formula, 'item'));
    } else if (n3Term instanceof Model.Formula) {
      this.analyse(n3Term);
    }
  }

  /** Whether `subject` is an inlinable blank node. */
  private isInlinable(subject: Model.N3Term): subject is Term.BlankNode {
    return Guards.isBlankNode(subject) && MutableHashSet.has(this.inlinable, subject.value);
  }

  // ---------------------------------------------------------------------------
  // Statements
  // ---------------------------------------------------------------------------

  private formulaBody(formula: Model.Formula, depth: number): string {
    const groups = new Map<string, Group>();
    formula.statements.forEach((statement) => {
      const key = statement.subject.key;
      let group = groups.get(key);
      if (group === undefined) {
        group = { first: statement, statements: [statement] };
        groups.set(key, group);
      } else group.statements.push(statement);
      if (this.isInlinable(statement.subject)) {
        this.inlineGroups.set(statement.subject.value, group.statements);
      }
    });
    const pad = this.unit.repeat(depth);
    const lines: Array<string> = [];
    const render = (group: Group) => {
      const subject = group.first.subject;
      if (this.isInlinable(subject)) {
        MutableHashSet.add(this.emitted, subject.value);
        lines.push(
          `${pad}[ ${this.predicateObjects(group.statements, depth + 1, ` ;\n${pad}${this.unit}`)} ] .`,
        );
        return;
      }
      const subj = this.term(subject, depth);
      lines.push(
        `${pad}${subj} ${this.predicateObjects(group.statements, depth, ` ;\n${pad}${this.unit}`)} .`,
      );
    };
    const deferred: Array<Group> = [];
    groups.forEach((group) => {
      const subject = group.first.subject;
      if (this.isInlinable(subject) && this.blanks.get(subject.value)?.refs === 1) {
        deferred.push(group);
        return;
      }
      render(group);
    });
    // Inlinable blank nodes that were never reached (reference cycles) are
    // written with labels.
    deferred.forEach((group) => {
      const subject = group.first.subject;
      if (!Guards.isBlankNode(subject) || MutableHashSet.has(this.emitted, subject.value)) return;
      MutableHashSet.remove(this.inlinable, subject.value);
      render(group);
    });
    return lines.join('\n') + (Array.isReadonlyArrayNonEmpty(lines) ? '\n' : '');
  }

  private predicateObjects(
    statements: ReadonlyArray<Model.Statement>,
    depth: number,
    separator: string,
  ): string {
    const byPredicate = new Map<
      string,
      { predicate: Model.N3Term; objects: Array<Model.N3Term> }
    >();
    statements.forEach((statement) => {
      const key = statement.predicate.key;
      const entry = byPredicate.get(key);
      if (entry === undefined) {
        byPredicate.set(key, { predicate: statement.predicate, objects: [statement.object] });
      } else entry.objects.push(statement.object);
    });
    return Array.map(
      Array.fromIterable(byPredicate.values()),
      ({ predicate, objects }) =>
        `${this.verb(predicate, depth)} ${objects.map((n3Term) => this.term(n3Term, depth)).join(', ')}`,
    ).join(separator);
  }

  private verb(n3Term: Model.N3Term, depth: number): string {
    if (Guards.isNamedNode(n3Term)) {
      if (n3Term.value === rdf.type.value) return 'a';
      if (n3Term.value === log.implies.value) return '=>';
      if (n3Term.value === log.isImpliedBy.value) return '<=';
      if (n3Term.value === sameAs.value) return '=';
    }
    return this.term(n3Term, depth);
  }

  // ---------------------------------------------------------------------------
  // Terms
  // ---------------------------------------------------------------------------

  // Plain refinements rather than `Match`: `term` runs for every term written.
  private term(n3Term: Model.N3Term, depth: number): string {
    if (Guards.isNamedNode(n3Term)) return this.iri(n3Term.value);
    if (Guards.isBlankNode(n3Term)) return this.blank(n3Term, depth);
    if (Guards.isLiteral(n3Term)) return this.literal(n3Term);
    if (Guards.isVariable(n3Term)) return this.variable(n3Term);
    if (n3Term instanceof Model.Collection) {
      return Array.isReadonlyArrayEmpty(n3Term.items)
        ? '()'
        : `( ${n3Term.items.map((item) => this.term(item, depth)).join(' ')} )`;
    }
    return this.formula(n3Term, depth);
  }

  private formula(formula: Model.Formula, depth: number): string {
    if (Array.isReadonlyArrayEmpty(formula.statements)) return '{}';
    const inner = this.formulaBody(formula, depth + 1);
    if (formula.statements.length === 1) {
      const line = inner.trim();
      if (!line.includes('\n') && line.length <= 80) return `{ ${line.replace(/ \.$/, '')} }`;
    }
    return `{\n${inner}${this.unit.repeat(depth)}}`;
  }

  private blank(blankNode: Term.BlankNode, depth: number): string {
    if (
      MutableHashSet.has(this.inlinable, blankNode.value) &&
      !MutableHashSet.has(this.emitted, blankNode.value)
    ) {
      MutableHashSet.add(this.emitted, blankNode.value);
      const statements = this.inlineGroups.get(blankNode.value);
      if (statements === undefined || Array.isReadonlyArrayEmpty(statements)) return '[]';
      const pad = this.unit.repeat(depth + 1);
      return `[ ${this.predicateObjects(statements, depth + 1, ` ;\n${pad}`)} ]`;
    }
    const known = this.blankLabels.get(blankNode.value);
    if (known !== undefined) return `_:${known}`;
    let label = BLANK_LABEL.test(blankNode.value) ? blankNode.value : `b${this.blankLabels.size}`;
    while (MutableHashSet.has(this.usedLabels, label)) {
      label = `${label}_`;
    }
    MutableHashSet.add(this.usedLabels, label);
    this.blankLabels.set(blankNode.value, label);
    return `_:${label}`;
  }

  private variable(variable: Term.Variable): string {
    const known = this.varNames.get(variable.value);
    if (known !== undefined) return `?${known}`;
    const name = isVarName(variable.value) ? variable.value : `v${this.varNames.size}`;
    this.varNames.set(variable.value, name);
    return `?${name}`;
  }

  private iri(value: string): string {
    const compact = PrefixMap.compact(this.prefixes, value);
    if (Option.isSome(compact) && isPnPrefix(compact.value[0])) {
      const [prefix, local] = compact.value;
      if (!local.endsWith('.')) {
        MutableHashSet.add(this.usedPrefixes, prefix);
        return `${prefix}:${local}`;
      }
    }
    if (Option.isSome(this.base)) {
      const rel = Iri.relativize(value, this.base.value);
      if (Option.isSome(rel)) return `<${Term.escapeIri(rel.value)}>`;
    }
    return `<${Term.escapeIri(value)}>`;
  }

  private literal(literal: Term.Literal): string {
    const dt = literal.datatype.value;
    if (literal.language === '') {
      if (dt === xsd.integer.value && INTEGER.test(literal.value)) return literal.value;
      if (dt === xsd.decimal.value && DECIMAL.test(literal.value)) return literal.value;
      if (dt === xsd.double.value && DOUBLE.test(literal.value)) return literal.value;
      if (dt === xsd.boolean.value && (literal.value === 'true' || literal.value === 'false'))
        return literal.value;
    }
    const quoted = this.quote(literal.value);
    if (literal.language !== '') {
      return Option.isNone(literal.direction)
        ? `${quoted}@${literal.language}`
        : `${quoted}^^${this.iri(`${i18n.base}${literal.language}_${literal.direction.value}`)}`;
    }
    if (dt === Term.XSD_STRING) return quoted;
    return `${quoted}^^${this.iri(dt)}`;
  }

  private quote(value: string): string {
    if (value.includes('\n') && !value.endsWith('"')) {
      const body = value.replace(/[\\"\u0000-\u0009\u000b-\u001f\u007f]/g, (ch) =>
        ch === '\\' || ch === '"' ? `\\${ch}` : Term.escapeString(ch),
      );
      return `"""${body}"""`;
    }
    return `"${Term.escapeString(value)}"`;
  }
}

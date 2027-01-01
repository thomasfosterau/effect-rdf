/**
 * Reads the RIF Core XML syntax from an XML tree.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as HashSet from 'effect/HashSet';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Iri from '../../Iri.ts';
import * as Xml from '../../rdfxml/Xml.ts';
import * as Term from '../../Term.ts';
import * as Xsd from '../../Xsd.ts';
import type { Conclusion, Constant, Document, Import, Local, Rule, Test } from '../Document.ts';
import { Expression, Formula } from '../Document.ts';
import { canonicalXml } from './xmlLiteral.ts';
import { PLAIN_LITERAL, RIF, RIF_IRI, RIF_LOCAL, XML_LITERAL } from './vocabulary.ts';

/**
 * Thrown where a document can't be read, and caught where reading starts.
 *
 * @internal
 */
export class Failure {
  readonly message: string;
  readonly position: Xml.Position;
  constructor(message: string, position: Xml.Position) {
    this.message = message;
    this.position = position;
  }
}

type Scope = HashSet.HashSet<string>;

/** A formula as it is read from either side of a rule. */
type Conjunct = Option.Option<Conclusion>;

const isConclusion = (formula: Formula): formula is Conclusion =>
  Predicate.isTagged(formula, 'Atom') || Predicate.isTagged(formula, 'Frame');

/** Reads one document; `base` resolves its relative IRIs. */
class Reader {
  readonly #base: Option.Option<string>;

  constructor(base: Option.Option<string>) {
    this.#base = base;
  }

  fail(message: string, { position }: { readonly position: Xml.Position }): never {
    throw new Failure(message, position);
  }

  /** The child elements, less the annotations any element can have. */
  children(element: Xml.Element): ReadonlyArray<Xml.Element> {
    return element.children.flatMap((child) => {
      if (Predicate.isTagged(child, 'Text'))
        return Xml.isWhitespace(child.value)
          ? []
          : this.fail(`Unexpected text in <${element.localName}>`, child);
      if (!Predicate.isTagged(child, 'Element')) return [];
      if (!Option.contains(child.namespace, RIF))
        return this.fail(`<${child.name}> is not in the RIF namespace`, child);
      return child.localName === 'id' || child.localName === 'meta' ? [] : [child];
    });
  }

  /** The only child, whose name must be `name` where one is given. */
  only(element: Xml.Element, name: Option.Option<string> = Option.none()): Xml.Element {
    const [child, ...rest] = this.children(element);
    if (child === undefined || Array.isReadonlyArrayNonEmpty(rest))
      return this.fail(`<${element.localName}> must contain exactly one element`, element);
    if (Option.exists(name, (expected) => expected !== child.localName)) this.unexpected(child);
    return child;
  }

  /** The two children, with the given names, of an element such as `<Equal>`. */
  pair(element: Xml.Element, first: string, second: string): readonly [Xml.Element, Xml.Element] {
    const [left, right, ...rest] = this.children(element);
    return left === undefined ||
      right === undefined ||
      Array.isReadonlyArrayNonEmpty(rest) ||
      left.localName !== first ||
      right.localName !== second
      ? this.fail(`<${element.localName}> must contain <${first}> then <${second}>`, element)
      : [left, right];
  }

  unexpected(element: Xml.Element): never {
    return this.fail(`<${element.localName}> is not allowed here in RIF Core`, element);
  }

  text(element: Xml.Element): string {
    return element.children
      .flatMap((child) => {
        if (Predicate.isTagged(child, 'Element'))
          return this.fail(`<${element.localName}> can only contain text`, child);
        return Predicate.isTagged(child, 'Text') ? [child.value] : [];
      })
      .join('');
  }

  iri(element: Xml.Element): string {
    const text = this.text(element).trim();
    const iri = Option.match(this.#base, {
      onNone: () => text,
      onSome: (base) => Iri.resolve(text, base),
    });
    return Iri.isAbsolute(iri) && Iri.isValid(iri)
      ? iri
      : this.fail(`"${text}" is not an absolute IRI`, element);
  }

  document(element: Xml.Element): Document {
    const imports: Array<Import> = [];
    const rules: Array<Rule> = [];
    this.children(element).forEach((child) => {
      if (child.localName === 'directive')
        imports.push(this.import(this.only(child, Option.some('Import'))));
      else if (child.localName === 'payload')
        rules.push(...this.group(this.only(child, Option.some('Group'))));
      else this.unexpected(child);
    });
    return { imports, rules };
  }

  import(element: Xml.Element): Import {
    const [location, profile, ...rest] = this.children(element);
    if (
      location === undefined ||
      location.localName !== 'location' ||
      (profile !== undefined && profile.localName !== 'profile') ||
      Array.isReadonlyArrayNonEmpty(rest)
    )
      return this.fail('<Import> must contain <location>, and can contain <profile>', element);
    const imported = { location: this.iri(location) };
    return profile === undefined ? imported : { ...imported, profile: this.iri(profile) };
  }

  group(element: Xml.Element): ReadonlyArray<Rule> {
    return this.children(element).flatMap((child) => {
      if (child.localName === 'behavior') return [];
      if (child.localName !== 'sentence') return this.unexpected(child);
      const sentence = this.only(child);
      return sentence.localName === 'Group' ? this.group(sentence) : [this.sentence(sentence)];
    });
  }

  sentence(element: Xml.Element): Rule {
    if (element.localName !== 'Forall') return this.clause(element, HashSet.empty());
    const { scope, formula } = this.quantified(element, HashSet.empty());
    return this.clause(formula, scope);
  }

  /** The variables a `<Forall>` or `<Exists>` declares, added to those in scope, and its formula. */
  quantified(element: Xml.Element, outer: Scope) {
    const children = this.children(element);
    const formula = Option.getOrElse(Array.last(children), () =>
      this.fail(`<${element.localName}> has no formula`, element),
    );
    if (formula.localName !== 'formula') this.unexpected(formula);
    const names = children.slice(0, -1).map((declare) => {
      if (declare.localName !== 'declare') return this.unexpected(declare);
      return this.text(this.only(declare, Option.some('Var'))).trim();
    });
    return {
      names,
      scope: HashSet.union(outer, HashSet.fromIterable(names)),
      formula: this.only(formula),
    };
  }

  clause(element: Xml.Element, scope: Scope): Rule {
    if (element.localName !== 'Implies')
      return { head: [this.conclusion(element, scope)], body: Formula.And({ formulas: [] }) };
    const [condition, conclusion] = this.pair(element, 'if', 'then');
    const then = this.only(conclusion);
    return {
      head:
        then.localName === 'And'
          ? this.formulas(then).map((formula) => this.conclusion(formula, scope))
          : [this.conclusion(then, scope)],
      body: this.formula(this.only(condition), scope),
    };
  }

  conclusion(element: Xml.Element, scope: Scope): Conclusion {
    const conjunct: Conjunct = Option.liftPredicate(this.formula(element, scope), isConclusion);
    return Option.getOrElse(conjunct, () =>
      this.fail(`A rule in RIF Core can't conclude <${element.localName}>`, element),
    );
  }

  /** The formulas in an `<And>` or `<Or>`. */
  formulas(element: Xml.Element): ReadonlyArray<Xml.Element> {
    return this.children(element).map((child) =>
      child.localName === 'formula' ? this.only(child) : this.unexpected(child),
    );
  }

  formula(element: Xml.Element, scope: Scope): Formula {
    const formulas = (): ReadonlyArray<Formula> =>
      this.formulas(element).map((child) => this.formula(child, scope));
    const expressions = (first: string, second: string) => {
      const [left, right] = this.pair(element, first, second);
      return [
        this.expression(this.only(left), scope),
        this.expression(this.only(right), scope),
      ] as const;
    };
    return Match.value(element.localName).pipe(
      Match.when('And', () => Formula.And({ formulas: formulas() })),
      Match.when('Or', () => Formula.Or({ formulas: formulas() })),
      Match.when('Exists', () => {
        const inner = this.quantified(element, scope);
        return Formula.Exists({
          variables: inner.names,
          formula: this.formula(inner.formula, inner.scope),
        });
      }),
      Match.when('Atom', () => {
        const { op, args } = this.application(element, scope);
        return Formula.Atom({ predicate: this.constant(op), args });
      }),
      Match.when('Frame', () => this.frame(element, scope)),
      Match.when('Member', () => {
        const [instance, type] = expressions('instance', 'class');
        return Formula.Member({ instance, class: type });
      }),
      Match.when('Equal', () => {
        const [left, right] = expressions('left', 'right');
        return Formula.Equal({ left, right });
      }),
      Match.when('External', () => this.test(element, scope)),
      Match.orElse(() => this.unexpected(element)),
    );
  }

  test(element: Xml.Element, scope: Scope): Test {
    const { op, args } = this.application(this.external(element, 'Atom'), scope);
    return Formula.Test({ predicate: this.builtIn(op), args });
  }

  frame(element: Xml.Element, scope: Scope): Formula {
    const [object, ...slots] = this.children(element);
    if (object === undefined || object.localName !== 'object')
      return this.fail('<Frame> must start with <object>', element);
    return Formula.Frame({
      object: this.expression(this.only(object), scope),
      slots: slots.map((slot) => {
        if (slot.localName !== 'slot') return this.unexpected(slot);
        const [key, value, ...rest] = this.children(slot);
        return key === undefined || value === undefined || Array.isReadonlyArrayNonEmpty(rest)
          ? this.fail('<slot> must contain a key and a value', slot)
          : { key: this.expression(key, scope), value: this.expression(value, scope) };
      }),
    });
  }

  /** What an `<External>` holds: an `<Atom>` for a predicate, an `<Expr>` for a function. */
  external(element: Xml.Element, name: 'Atom' | 'Expr'): Xml.Element {
    return this.only(this.only(element, Option.some('content')), Option.some(name));
  }

  /** The operator and arguments of an `<Atom>` or `<Expr>`. */
  application(element: Xml.Element, scope: Scope) {
    const [op, args, ...rest] = this.children(element);
    if (op === undefined || op.localName !== 'op')
      return this.fail(`<${element.localName}> must start with <op>`, element);
    if (args !== undefined && args.localName !== 'args') this.unexpected(args);
    rest.forEach((extra) => this.unexpected(extra));
    return {
      op: this.only(op, Option.some('Const')),
      args:
        args === undefined
          ? []
          : this.children(args).map((argument) => this.expression(argument, scope)),
    };
  }

  /** The IRI of a built-in. */
  builtIn(element: Xml.Element): Term.NamedNode {
    const constant = this.constant(element);
    return Predicate.isTagged(constant, 'Constant') && Term.isNamedNode(constant.term)
      ? constant.term
      : this.fail('A built-in must be named by an IRI', element);
  }

  expression(element: Xml.Element, scope: Scope): Expression {
    return Match.value(element.localName).pipe(
      Match.when('Const', () => this.constant(element)),
      Match.when('Var', () => {
        const name = this.text(element).trim();
        return HashSet.has(scope, name)
          ? Expression.Variable({ name })
          : this.fail(`The variable ?${name} is not declared`, element);
      }),
      Match.when('List', () => this.list(element)),
      Match.when('External', () => {
        const { op, args } = this.application(this.external(element, 'Expr'), scope);
        return Expression.Call({ function: this.builtIn(op), args });
      }),
      Match.orElse(() => this.unexpected(element)),
    );
  }

  list(element: Xml.Element): Expression {
    const [items, ...rest] = this.children(element);
    rest.forEach((extra) => this.unexpected(extra));
    if (items === undefined) return Expression.List({ items: [] });
    if (items.localName !== 'items') return this.unexpected(items);
    // RIF Core lists are ground: no variable is in scope.
    return Expression.List({
      items: this.children(items).map((item) => this.expression(item, HashSet.empty())),
    });
  }

  constant(element: Xml.Element): Constant | Local {
    const type = Option.match(
      Array.findFirst(
        element.attributes,
        ({ localName, namespace }) => localName === 'type' && Option.isNone(namespace),
      ),
      {
        onNone: () => this.fail('<Const> has no type', element),
        onSome: ({ value }) => value,
      },
    );
    if (type === RIF_IRI) return Expression.Constant({ term: Term.namedNode(this.iri(element)) });
    const text = this.text(element);
    if (type === RIF_LOCAL) return Expression.Local({ name: text });
    const literal = this.literal(type, text, element);
    const valid =
      type === XML_LITERAL ? Option.isSome(canonicalXml(text)) : Xsd.isWellFormed(literal);
    return valid
      ? Expression.Constant({ term: literal })
      : this.fail(`"${text}" is not a valid <${type}>`, element);
  }

  literal(type: string, text: string, element: Xml.Element): Term.Literal {
    if (type !== PLAIN_LITERAL) return new Term.Literal(text, Term.namedNode(type));
    // `text@language`, where the language can be empty but the `@` can't be left out.
    const at = text.lastIndexOf('@');
    if (at === -1) return this.fail(`"${text}" has no "@" before its language`, element);
    return at === text.length - 1
      ? Term.literal(text.slice(0, at))
      : Term.literal(text.slice(0, at), text.slice(at + 1));
  }
}

const read = <A>(
  input: string,
  base: Option.Option<string>,
  reading: (reader: Reader, root: Xml.Element) => A,
): Result.Result<A, Failure> =>
  Result.flatMap(
    Result.mapError(
      Xml.parseResult(input),
      ({ message, line, column, offset }) => new Failure(message, { line, column, offset }),
    ),
    ({ root }) =>
      Result.try({
        try: () => {
          const reader = new Reader(base);
          if (!Option.contains(root.namespace, RIF))
            reader.fail(`<${root.name}> is not in the RIF namespace`, root);
          return reading(reader, root);
        },
        catch: (error) => {
          if (error instanceof Failure) return error;
          throw error;
        },
      }),
  );

/** @internal */
export const readDocument = (
  input: string,
  base: Option.Option<string>,
): Result.Result<Document, Failure> =>
  read(input, base, (reader, root) =>
    root.localName === 'Document' ? reader.document(root) : reader.unexpected(root),
  );

/** @internal */
export const readFormula = (
  input: string,
  base: Option.Option<string>,
): Result.Result<Formula, Failure> =>
  read(input, base, (reader, root) => reader.formula(root, HashSet.empty()));

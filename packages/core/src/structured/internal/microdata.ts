/**
 * The Microdata to RDF conversion (W3C Interest Group Note, 2014 and its
 * 2021 editor's draft), with `itemprop-reverse`, over an HTML tree.
 */
import * as Html from '@thomasfosterau/effect-xml/Html';
import * as Array from 'effect/Array';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Record from 'effect/Record';
import * as Iri from '../../Iri.ts';
import * as Term from '../../Term.ts';

const RDF_TYPE = Term.namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type');
const XSD = 'http://www.w3.org/2001/XMLSchema#';

/** Deeper item nesting fails rather than exhausts the stack. */
export const MAX_DEPTH = 1024;

type Resource = Term.NamedNode | Term.BlankNode;
type Value = Resource | Term.Literal;

/** A statement the conversion makes. */
export interface Statement {
  readonly subject: Resource;
  readonly predicate: Term.NamedNode;
  readonly object: Value;
}

/** A vocabulary's entry in a registry: the properties that imply others. */
export interface VocabularyEntry {
  readonly properties?: Readonly<
    Record<
      string,
      {
        readonly subPropertyOf?: string | ReadonlyArray<string>;
        readonly equivalentProperty?: string | ReadonlyArray<string>;
      }
    >
  >;
}

/** Vocabulary entries by URI prefix. */
export type Registry = Readonly<Record<string, VocabularyEntry>>;

/** Thrown when an item is, through `itemref`, a property of itself. */
export class Recursion {
  readonly message = 'an item is a property of itself (through itemref)';
}

/** Thrown when items nest deeper than {@link MAX_DEPTH}. */
export class TooDeep {
  readonly message = `items nest deeper than ${MAX_DEPTH} levels`;
}

const URL_ELEMENTS: ReadonlyMap<string, string> = new Map([
  ['a', 'href'],
  ['area', 'href'],
  ['link', 'href'],
  ['audio', 'src'],
  ['embed', 'src'],
  ['iframe', 'src'],
  ['img', 'src'],
  ['source', 'src'],
  ['track', 'src'],
  ['video', 'src'],
  ['object', 'data'],
]);

const ZONE = '(?:Z|[+-]\\d{2}:\\d{2})?';
const TIME_TYPES: ReadonlyArray<readonly [RegExp, string]> = [
  [new RegExp(`^-?\\d{4,}-\\d{2}-\\d{2}${ZONE}$`, 'u'), 'date'],
  [new RegExp(`^\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?${ZONE}$`, 'u'), 'time'],
  [
    new RegExp(`^-?\\d{4,}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?${ZONE}$`, 'u'),
    'dateTime',
  ],
  [new RegExp(`^-?\\d{4,}-\\d{2}${ZONE}$`, 'u'), 'gYearMonth'],
  [new RegExp(`^-?\\d{4,}${ZONE}$`, 'u'), 'gYear'],
  [
    /^-?P(?=\d|T\d)(?:\d+Y)?(?:\d+M)?(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$/u,
    'duration',
  ],
];
const INTEGER = /^[+-]?\d+$/u;
const DOUBLE = /^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[+-]?INF|NaN)$/u;

const tokens = (value: Option.Option<string>): ReadonlyArray<string> =>
  Option.match(value, {
    onNone: () => [],
    onSome: (text) => Array.dedupe(text.split(/[\t\n\f\r ]+/u).filter((part) => part !== '')),
  });

const has = (element: Html.HtmlElement, name: string): boolean =>
  Option.isSome(element.attribute(name));

const typed = (datatype: string) => (value: string) =>
  Term.literal(value, Term.namedNode(`${XSD}${datatype}`));

const numberValue = (element: Html.HtmlElement): Term.Literal => {
  const value = Option.getOrElse(element.attribute('value'), () => '');
  if (INTEGER.test(value)) return typed('integer')(value);
  return DOUBLE.test(value) ? typed('double')(value) : Term.literal(value);
};

/** The document-wide facts the conversion needs: ids, languages, tree order. */
interface Index {
  readonly ids: Map<string, Html.HtmlElement>;
  readonly language: Map<Html.HtmlElement, string>;
  readonly order: Map<Html.HtmlElement, number>;
  readonly topLevel: ReadonlyArray<Html.HtmlElement>;
}

const languageOf = (element: Html.HtmlElement, inherited: string): string =>
  Option.match(
    Option.orElse(element.attribute('xml:lang'), () => element.attribute('lang')),
    {
      onNone: () => inherited,
      onSome: (line) => line.trim(),
    },
  );

const indexOf = (root: Html.HtmlElement): Index => {
  const ids = new Map<string, Html.HtmlElement>();
  const language = new Map<Html.HtmlElement, string>();
  const order = new Map<Html.HtmlElement, number>();
  const topLevel: Array<Html.HtmlElement> = [];
  const stack: Array<readonly [Html.HtmlElement, string]> = [[root, '']];
  while (Array.isReadonlyArrayNonEmpty(stack)) {
    const [element, inherited] = stack.pop() ?? [root, ''];
    const lang = languageOf(element, inherited);
    order.set(element, order.size);
    language.set(element, lang);
    const id = element.attribute('id');
    if (Option.isSome(id) && !ids.has(id.value)) ids.set(id.value, element);
    if (has(element, 'itemscope') && !has(element, 'itemprop') && !has(element, 'itemprop-reverse'))
      topLevel.push(element);
    const children = element.elements;
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (child !== undefined) stack.push([child, lang]);
    }
  }
  return { ids, language, order, topLevel };
};

/** Surrogates without their pair, which `encodeURIComponent` throws on. */
const LONE_SURROGATES = /\p{Surrogate}/gu;

/** The item's property elements (Microdata, "associating names with items"), in tree order. */
const propertiesOf = (index: Index, item: Html.HtmlElement): ReadonlyArray<Html.HtmlElement> => {
  const pending: Array<Html.HtmlElement> = [...item.elements];
  for (const id of tokens(item.attribute('itemref'))) {
    const referenced = index.ids.get(id);
    if (referenced !== undefined) pending.push(referenced);
  }
  const seen = new Set<Html.HtmlElement>();
  const results: Array<Html.HtmlElement> = [];
  while (Array.isReadonlyArrayNonEmpty(pending)) {
    const current = pending.pop() ?? item;
    if (current === item || seen.has(current)) continue;
    seen.add(current);
    if (!has(current, 'itemscope')) pending.push(...current.elements);
    if (has(current, 'itemprop') || has(current, 'itemprop-reverse')) results.push(current);
  }
  return Array.sort(
    results,
    Order.mapInput(
      Order.Number,
      (htmlElement: Html.HtmlElement) => index.order.get(htmlElement) ?? 0,
    ),
  );
};

class Converter {
  readonly #index: Index;
  readonly #base: string;
  readonly #registry: Registry;
  readonly #blank: () => Term.BlankNode;
  readonly #memory = new Map<Html.HtmlElement, Resource>();
  readonly #inProgress = new Set<Html.HtmlElement>();
  readonly statements: Array<Statement> = [];

  constructor(index: Index, base: string, registry: Registry, blank: () => Term.BlankNode) {
    this.#index = index;
    this.#base = base;
    this.#registry = registry;
    this.#blank = blank;
  }

  properties(item: Html.HtmlElement): ReadonlyArray<Html.HtmlElement> {
    return propertiesOf(this.#index, item);
  }

  /** The vocabulary an item's properties expand against, and its registry entry. */
  vocabulary(
    types: ReadonlyArray<string>,
    inherited: Option.Option<string>,
  ): Option.Option<string> {
    const first = types[0];
    if (first === undefined) return inherited;
    const prefix = Record.keys(this.#registry).find((key) => first.startsWith(key));
    if (prefix !== undefined) return Option.some(prefix);
    const cut = Math.max(first.lastIndexOf('#'), first.lastIndexOf('/'));
    return Option.some(first.slice(0, cut + 1));
  }

  predicate(name: string, vocabulary: Option.Option<string>): Term.NamedNode {
    if (Iri.isAbsolute(name)) return Term.namedNode(name);
    return Term.namedNode(
      Option.match(vocabulary, {
        onNone: () =>
          Iri.resolve(
            `#${encodeURIComponent(name.replace(LONE_SURROGATES, '\uFFFD'))}`,
            this.#base,
          ),
        onSome: (value) => `${value}${name}`,
      }),
    );
  }

  /** The properties a registry says a predicate implies. */
  implied(
    predicate: Term.NamedNode,
    vocabulary: Option.Option<string>,
  ): ReadonlyArray<Term.NamedNode> {
    if (Option.isNone(vocabulary) || !predicate.value.startsWith(vocabulary.value)) return [];
    const entry =
      this.#registry[vocabulary.value]?.properties?.[
        predicate.value.slice(vocabulary.value.length)
      ];
    if (entry === undefined) return [];
    return [
      ...Array.ensure(entry.subPropertyOf ?? []),
      ...Array.ensure(entry.equivalentProperty ?? []),
    ].map(Term.namedNode);
  }

  literal(element: Html.HtmlElement, value: string): Term.Literal {
    const language = this.#index.language.get(element) ?? '';
    return language === '' ? Term.literal(value) : Term.literal(value, language);
  }

  /** A non-item property value (Microdata, "values"), typed as the conversion types it. */
  value(element: Html.HtmlElement): Value {
    if (element.namespace !== 'html') return this.literal(element, element.textContent);
    if (element.name === 'meta')
      return this.literal(
        element,
        Option.getOrElse(element.attribute('content'), () => ''),
      );
    if (element.name === 'data' || element.name === 'meter') return numberValue(element);
    if (element.name === 'time') return this.timeValue(element);
    return Option.match(Option.fromUndefinedOr(URL_ELEMENTS.get(element.name)), {
      onNone: () => this.literal(element, element.textContent),
      onSome: (attribute) => this.urlValue(element, attribute),
    });
  }

  urlValue(element: Html.HtmlElement, attribute: string): Value {
    return Option.match(element.attribute(attribute), {
      onNone: () => Term.literal(''),
      onSome: (url) => Term.namedNode(Iri.resolve(url.trim(), this.#base)),
    });
  }

  timeValue(element: Html.HtmlElement): Value {
    const value = Option.getOrElse(element.attribute('datetime'), () => element.textContent);
    const match = TIME_TYPES.find(([re]) => re.test(value));
    return match === undefined ? this.literal(element, value) : typed(match[1])(value);
  }

  /** Generates an item's statements and returns its subject. */
  item(item: Html.HtmlElement, inherited: Option.Option<string>): Resource {
    if (this.#inProgress.has(item)) throw new Recursion();
    const known = this.#memory.get(item);
    if (known !== undefined) return known;
    if (this.#inProgress.size >= MAX_DEPTH) throw new TooDeep();
    const subject = Option.match(item.attribute('itemid'), {
      onNone: (): Resource => this.#blank(),
      onSome: (id) => Term.namedNode(Iri.resolve(id.trim(), this.#base)),
    });
    this.#memory.set(item, subject);
    this.#inProgress.add(item);
    const types = tokens(item.attribute('itemtype')).filter(Iri.isAbsolute);
    for (const type of types)
      this.statements.push({ subject, predicate: RDF_TYPE, object: Term.namedNode(type) });
    const vocabulary = this.vocabulary(types, inherited);
    for (const element of this.properties(item)) this.property(subject, element, vocabulary);
    this.#inProgress.delete(item);
    return subject;
  }

  property(subject: Resource, element: Html.HtmlElement, vocabulary: Option.Option<string>): void {
    const names = tokens(element.attribute('itemprop'));
    const reverse = tokens(element.attribute('itemprop-reverse'));
    const isItem = has(element, 'itemscope');
    const value = isItem ? this.item(element, vocabulary) : this.value(element);
    for (const name of names) {
      const predicate = this.predicate(name, vocabulary);
      for (const namedNode of [predicate, ...this.implied(predicate, vocabulary)])
        this.statements.push({ subject, predicate: namedNode, object: value });
    }
    if (Term.isLiteral(value)) return;
    for (const name of reverse) {
      const predicate = this.predicate(name, vocabulary);
      for (const namedNode of [predicate, ...this.implied(predicate, vocabulary)])
        this.statements.push({ subject: value, predicate: namedNode, object: subject });
    }
  }
}

/**
 * The statements a page's microdata makes. Throws {@link Recursion} or
 * {@link TooDeep}; the caller turns them into parse errors.
 */
export const convert = (
  root: Html.HtmlElement,
  base: string,
  registry: Registry,
  blank: () => Term.BlankNode,
): ReadonlyArray<Statement> => {
  const facts = indexOf(root);
  const converter = new Converter(facts, base, registry, blank);
  for (const item of facts.topLevel) converter.item(item, Option.none());
  return converter.statements;
};

/** An item in the Microdata JSON form (HTML, "Converting HTML to other formats: JSON"). */
export interface JsonItem {
  readonly type?: ReadonlyArray<string>;
  readonly id?: string;
  readonly properties: Readonly<Record<string, ReadonlyArray<string | JsonItem>>>;
}

/** A page's items in the Microdata JSON form. */
export interface JsonDocument {
  readonly items: ReadonlyArray<JsonItem>;
}

/** The HTML standard's value of a non-item property element, as a string. */
const stringValue = (element: Html.HtmlElement, base: string): string => {
  if (element.namespace !== 'html') return element.textContent;
  const attribute = (name: string) => Option.getOrElse(element.attribute(name), () => '');
  if (element.name === 'meta') return attribute('content');
  if (element.name === 'data' || element.name === 'meter') return attribute('value');
  if (element.name === 'time')
    return Option.getOrElse(element.attribute('datetime'), () => element.textContent);
  return Option.match(Option.fromUndefinedOr(URL_ELEMENTS.get(element.name)), {
    onNone: () => element.textContent,
    onSome: (name) =>
      Option.match(element.attribute(name), {
        onNone: () => '',
        onSome: (url) => Iri.resolve(url.trim(), base),
      }),
  });
};

/**
 * The page's items in the HTML standard's JSON form. An item that is,
 * through `itemref`, a property of itself appears there as `"ERROR"`.
 * Throws {@link TooDeep}.
 */
export const toJson = (root: Html.HtmlElement, base: string): JsonDocument => {
  const facts = indexOf(root);
  const object = (item: Html.HtmlElement, memory: ReadonlySet<Html.HtmlElement>): JsonItem => {
    if (memory.size > MAX_DEPTH) throw new TooDeep();
    const properties = new Map<string, Array<string | JsonItem>>();
    for (const element of propertiesOf(facts, item)) {
      const value = !has(element, 'itemscope')
        ? stringValue(element, base)
        : memory.has(element)
          ? 'ERROR'
          : object(element, new Set([...memory, element]));
      for (const name of tokens(element.attribute('itemprop'))) {
        const values = properties.get(name) ?? [];
        values.push(value);
        properties.set(name, values);
      }
    }
    const types = tokens(item.attribute('itemtype'));
    const id = item.attribute('itemid');
    return {
      ...(Array.isReadonlyArrayNonEmpty(types) && { type: types }),
      ...(Array.isReadonlyArrayNonEmpty(types) &&
        Option.isSome(id) && { id: Iri.resolve(id.value.trim(), base) }),
      properties: Record.fromEntries(properties),
    };
  };
  return { items: facts.topLevel.map((item) => object(item, new Set([item]))) };
};

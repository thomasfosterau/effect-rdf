/**
 * The RDFa 1.1 processing sequence (RDFa Core 1.1, section 7.5) over an HTML
 * tree, with the HTML+RDFa 1.1 host language rules.
 */
import * as Html from '@thomasfosterau/effect-xml/Html';
import * as Array from 'effect/Array';
import * as Record from 'effect/Record';
import * as Option from 'effect/Option';
import * as Iri from '../../Iri.ts';
import * as Term from '../../Term.ts';
import { initialPrefixes, initialTerms, XHV } from './context.ts';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF_TYPE = Term.namedNode(`${RDF}type`);
const RDF_FIRST = Term.namedNode(`${RDF}first`);
const RDF_REST = Term.namedNode(`${RDF}rest`);
const RDF_NIL = Term.namedNode(`${RDF}nil`);
const RDF_XML_LITERAL = `${RDF}XMLLiteral`;
const RDF_HTML = `${RDF}HTML`;
const RDFA_COPY = 'http://www.w3.org/ns/rdfa#copy';
const RDFA_PATTERN = 'http://www.w3.org/ns/rdfa#Pattern';
const ROLE = Term.namedNode(`${XHV}role`);
const USES_VOCABULARY = Term.namedNode('http://www.w3.org/ns/rdfa#usesVocabulary');

/** Deeper documents fail rather than exhaust the stack. */
export const MAX_DEPTH = 1024;

/** Thrown when the document nests deeper than {@link MAX_DEPTH}. */
export class TooDeep {
  readonly message = `the document nests deeper than ${MAX_DEPTH} elements`;
}

type Resource = Term.NamedNode | Term.BlankNode;
type Value = Resource | Term.Literal;

/** A statement the processor makes: never a triple term. */
export interface Statement {
  readonly subject: Resource;
  readonly predicate: Term.NamedNode;
  readonly object: Value;
}

interface Incomplete {
  readonly predicate: Option.Option<Term.NamedNode>;
  readonly direction: 'forward' | 'reverse' | 'list';
  readonly list: Array<Value>;
}

/** Lists by predicate IRI; a mapping is shared with the parent until an element starts its own. */
type ListMapping = Map<
  string,
  { readonly predicate: Term.NamedNode; readonly items: Array<Value> }
>;

interface Context {
  readonly base: string;
  readonly parentSubject: Resource;
  readonly parentObject: Option.Option<Resource>;
  readonly prefixes: Readonly<Record<string, string>>;
  readonly terms: Readonly<Record<string, string>>;
  readonly vocabulary: Option.Option<string>;
  readonly language: string;
  readonly incomplete: ReadonlyArray<Incomplete>;
  readonly lists: ListMapping;
}

/** A processor graph message (RDFa Core, section 7.6.1): its `rdfa:` class and description. */
export interface Message {
  readonly kind: 'UnresolvedTerm' | 'UnresolvedCURIE' | 'PrefixRedefinition';
  readonly description: string;
}

/** The statements, declared prefixes and processor messages, for the parse result. */
export interface Output {
  readonly triples: ReadonlyArray<Statement>;
  readonly prefixes: Readonly<Record<string, string>>;
  readonly messages: ReadonlyArray<Message>;
}

const TERM = /^[A-Za-z_][\w.\-/]*$/u;
const PREFIX_DECLARATION = /^\s*([A-Za-z_][\w.-]*):\s*$/u;

const DATETIME_TYPES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^-?P(?:\d+Y)?(?:\d+M)?(?:\d+D)?(?:T(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$/u, 'duration'],
  [/^-?\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/u, 'dateTime'],
  [/^-?\d{4,}-\d{2}-\d{2}(?:Z|[+-]\d{2}:?\d{2})?$/u, 'date'],
  [/^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/u, 'time'],
  [/^-?\d{4,}-\d{2}$/u, 'gYearMonth'],
  [/^-?\d{4,}$/u, 'gYear'],
];

/** The XSD datatype HTML+RDFa infers for a `datetime` value, if any. */
const datetimeType = (value: string): Option.Option<Term.NamedNode> => {
  for (const [pattern, type] of DATETIME_TYPES) {
    if (pattern.test(value)) return Option.some(Term.namedNode(XSD + type));
  }
  return Option.none();
};

const tokens = (value: string): ReadonlyArray<string> =>
  value.split(/[ \t\n\r\f]+/u).filter((token) => token !== '');

const lookupIgnoringCase = (
  map: Readonly<Record<string, string>>,
  key: string,
): Option.Option<string> =>
  Option.orElse(Record.get(map, key), () => Record.get(map, key.toLowerCase()));

const RESOURCE_ATTRIBUTES = ['resource', 'href', 'src'] as const;

/** `xmlns:prefix` declarations. */
const xmlnsDeclarations = (element: Html.HtmlElement): Array<readonly [string, string]> => {
  const found: Array<readonly [string, string]> = [];
  for (const attribute of element.attributes) {
    const prefix = attribute.qualifiedName.startsWith('xmlns:')
      ? attribute.qualifiedName.slice(6).toLowerCase()
      : '';
    if (prefix !== '' && prefix !== '_' && attribute.value !== '')
      found.push([prefix, attribute.value]);
  }
  return found;
};

/** The pairs of a `prefix` attribute (`ex: http://example.org/ …`). */
const prefixDeclarations = (value: string): Array<readonly [string, string]> => {
  const found: Array<readonly [string, string]> = [];
  const parts = tokens(value);
  for (let index = 0; index + 1 < parts.length; index += 1) {
    const match = PREFIX_DECLARATION.exec(parts[index] ?? '');
    const iri = parts[index + 1] ?? '';
    if (match === null || iri.endsWith(':')) continue;
    const prefix = (match[1] ?? '').toLowerCase();
    if (prefix !== '_') found.push([prefix, iri]);
    index += 1;
  }
  return found;
};

const curiesOnly = (value: string): string =>
  tokens(value)
    .filter((token) => token.includes(':'))
    .join(' ');

/** `@rel` or `@rev`; beside `@property` (HTML+RDFa) only their CURIEs and IRIs count. */
const linkAttribute = (
  element: Html.HtmlElement,
  name: string,
  hasProperty: boolean,
): Option.Option<string> => {
  const value = attributeOf(element, name);
  return hasProperty ? Option.filter(Option.map(value, curiesOnly), (text) => text !== '') : value;
};

/** One element being processed: its attributes as the steps read them. */
interface Step {
  readonly element: Html.HtmlElement;
  /** The parent's evaluation context. */
  readonly context: Context;
  /** The context with this element's vocabulary, prefixes and language. */
  readonly local: Context;
  readonly isRoot: boolean;
  readonly about: Option.Option<Resource>;
  readonly rels: ReadonlyArray<Term.NamedNode>;
  readonly revs: ReadonlyArray<Term.NamedNode>;
  readonly hasRelOrRev: boolean;
  readonly hasTypeof: boolean;
  readonly hasProperty: boolean;
  readonly isHeadOrBody: boolean;
}

/** What steps 5 and 6 decide. */
interface Subjects {
  readonly newSubject: Option.Option<Resource>;
  readonly currentObject: Option.Option<Resource>;
  readonly typedResource: Option.Option<Resource>;
  readonly skip: boolean;
}

const has = (step: Step, name: string): boolean => Option.isSome(attributeOf(step.element, name));
const get = (step: Step, name: string): string =>
  Option.getOrElse(attributeOf(step.element, name), () => '');

class Processor {
  readonly triples: Array<Statement> = [];
  readonly declared: Record<string, string> = {};
  readonly messages: Array<Message> = [];
  private readonly labels = new Map<string, Term.BlankNode>();
  private fresh = 0;

  private readonly blankNodePrefix: string;
  readonly serializeChildren: (element: Html.HtmlElement) => string;
  /** Whether the HTML host language rules (`lang`, `<head>` and `<body>`) apply. */
  readonly isHtml: boolean;
  readonly documentIri: string;

  constructor(
    blankNodePrefix: string,
    serializeChildren: (element: Html.HtmlElement) => string,
    isHtml: boolean,
    documentIri: string,
  ) {
    this.documentIri = documentIri;
    this.blankNodePrefix = blankNodePrefix;
    this.serializeChildren = serializeChildren;
    this.isHtml = isHtml;
  }

  blank(): Term.BlankNode {
    return Term.blankNode(`${this.blankNodePrefix}${(this.fresh++).toString(36)}`);
  }

  /** The node `_:label` names: the same one throughout the document. */
  labelled(label: string): Term.BlankNode {
    const known = this.labels.get(label);
    if (known !== undefined) return known;
    const node = Term.blankNode(`${this.blankNodePrefix}l_${label}`);
    this.labels.set(label, node);
    return node;
  }

  emit(subject: Resource, predicate: Term.NamedNode, object: Value): void {
    this.triples.push({ subject, predicate, object });
  }

  /** A CURIE (`prefix:reference`, `_:label`, `:reference`), if its prefix is known. */
  curie(value: string, context: Context): Option.Option<Resource> {
    const colon = value.indexOf(':');
    if (colon < 0) return Option.none();
    const prefix = value.slice(0, colon);
    const reference = value.slice(colon + 1);
    if (reference.startsWith('//')) return Option.none();
    if (prefix === '_') return Option.some(this.labelled(reference));
    if (prefix === '') return Option.some(Term.namedNode(XHV + reference));
    // A relative prefix IRI is not resolved against `@base` / `xml:base`, only against the document's own IRI.
    return Option.map(lookupIgnoringCase(context.prefixes, prefix.toLowerCase()), (iri) => {
      const full = iri + reference;
      return Term.namedNode(Iri.isAbsolute(full) ? full : Iri.resolve(full, this.documentIri));
    });
  }

  /** `@about` and `@resource`: a safe CURIE, a CURIE or a relative IRI. */
  safeCurieOrCurieOrIri(value: string, context: Context): Option.Option<Resource> {
    if (value.startsWith('[') && value.endsWith(']')) {
      const curie = this.curie(value.slice(1, -1), context);
      if (Option.isNone(curie))
        this.messages.push({ kind: 'UnresolvedCURIE', description: `Unresolved CURIE: ${value}` });
      return curie;
    }
    return Option.orElse(this.curie(value, context), () =>
      Option.some(Term.namedNode(Iri.resolve(value, context.base))),
    );
  }

  /** `@typeof`, `@rel`, `@rev`, `@property`, `@datatype`: a term, a CURIE or an absolute IRI. */
  termOrCurieOrAbsoluteIri(value: string, context: Context): Option.Option<Resource> {
    const isTerm = TERM.test(value) && !value.includes(':');
    const resolved = isTerm
      ? Option.match(context.vocabulary, {
          onSome: (vocabulary) => Option.some<Resource>(Term.namedNode(vocabulary + value)),
          onNone: () =>
            Option.map(lookupIgnoringCase(context.terms, value), (iri) => Term.namedNode(iri)),
        })
      : Option.orElse(this.curie(value, context), () =>
          Iri.isAbsolute(value) ? Option.some(Term.namedNode(value)) : Option.none(),
        );
    if (Option.isNone(resolved))
      this.messages.push(
        isTerm
          ? { kind: 'UnresolvedTerm', description: `Unresolved term: ${value}` }
          : { kind: 'UnresolvedCURIE', description: `Unresolved CURIE: ${value}` },
      );
    return resolved;
  }

  /** The resources a space-separated attribute value lists. */
  types(value: string, context: Context): ReadonlyArray<Resource> {
    const out: Array<Resource> = [];
    for (const token of tokens(value)) {
      const resolved = this.termOrCurieOrAbsoluteIri(token, context);
      if (Option.isSome(resolved)) out.push(resolved.value);
    }
    return out;
  }

  /** The named nodes a space-separated attribute value lists (blank nodes are not predicates). */
  predicates(value: string, context: Context): ReadonlyArray<Term.NamedNode> {
    return this.types(value, context).filter(Term.isNamedNode);
  }

  prefixesOf(element: Html.HtmlElement, inherited: Readonly<Record<string, string>>) {
    const found = [
      ...xmlnsDeclarations(element),
      ...prefixDeclarations(Option.getOrElse(attributeOf(element, 'prefix'), () => '')),
    ];
    if (Array.isReadonlyArrayEmpty(found)) return inherited;
    for (const [prefix, iri] of found) {
      this.declared[prefix] = iri;
      const previous = Record.get(inherited, prefix);
      if (Option.isSome(previous) && previous.value !== iri)
        this.messages.push({
          kind: 'PrefixRedefinition',
          description: `Prefix ${prefix} redefined from <${previous.value}> to <${iri}>`,
        });
    }
    return { ...inherited, ...Record.fromEntries(found) };
  }

  /** The first of `@resource`, `@href` and `@src` that names a resource. */
  firstResource(element: Html.HtmlElement, context: Context): Option.Option<Resource> {
    for (const name of RESOURCE_ATTRIBUTES) {
      const value = attributeOf(element, name);
      if (Option.isNone(value)) continue;
      const resolved =
        name === 'resource'
          ? this.safeCurieOrCurieOrIri(value.value, context)
          : Option.some(Term.namedNode(Iri.resolve(value.value, context.base)));
      if (Option.isSome(resolved)) return resolved;
    }
    return Option.none();
  }

  /** Steps 2 to 4: the default vocabulary, prefixes and language. */
  localContext(element: Html.HtmlElement, parent: Context): Context {
    const context = this.withXmlBase(element, parent);
    const vocab = attributeOf(element, 'vocab');
    let vocabulary = context.vocabulary;
    if (Option.isSome(vocab)) {
      const value = vocab.value.trim();
      vocabulary = value === '' ? Option.none() : Option.some(Iri.resolve(value, context.base));
      Option.map(vocabulary, (iri) =>
        this.emit(Term.namedNode(context.base), USES_VOCABULARY, Term.namedNode(iri)),
      );
    }
    const lang = Option.orElse(attributeOf(element, 'xml:lang'), () =>
      this.isHtml ? attributeOf(element, 'lang') : Option.none(),
    );
    return {
      ...context,
      vocabulary,
      prefixes: this.prefixesOf(element, context.prefixes),
      language: Option.match(lang, {
        onNone: () => context.language,
        onSome: (line) => line.trim(),
      }),
    };
  }

  /** XML host languages: `xml:base` sets the base for the element and its content. */
  withXmlBase(element: Html.HtmlElement, context: Context): Context {
    if (this.isHtml) return context;
    return Option.match(attributeOf(element, 'xml:base'), {
      onNone: () => context,
      onSome: (base) => ({ ...context, base: Iri.resolve(base.trim(), context.base) }),
    });
  }

  step(element: Html.HtmlElement, context: Context, isRoot: boolean): Step {
    const local = this.localContext(element, context);
    const hasProperty = Option.isSome(attributeOf(element, 'property'));
    const rel = linkAttribute(element, 'rel', hasProperty);
    const rev = linkAttribute(element, 'rev', hasProperty);
    return {
      element,
      context,
      local,
      isRoot,
      about: Option.flatMap(attributeOf(element, 'about'), (value) =>
        this.safeCurieOrCurieOrIri(value, local),
      ),
      rels: Option.match(rel, {
        onNone: () => [],
        onSome: (value) => this.predicates(value, local),
      }),
      revs: Option.match(rev, {
        onNone: () => [],
        onSome: (value) => this.predicates(value, local),
      }),
      hasRelOrRev: Option.isSome(rel) || Option.isSome(rev),
      hasTypeof: Option.isSome(attributeOf(element, 'typeof')),
      hasProperty,
      isHeadOrBody:
        this.isHtml &&
        element.namespace === 'html' &&
        (element.name === 'head' || element.name === 'body'),
    };
  }

  /** `@about`, else the document for the root element, else the parent object. */
  aboutSubject(step: Step): Option.Option<Resource> {
    if (Option.isSome(step.about)) return step.about;
    return step.isRoot ? Option.some(Term.namedNode(step.local.base)) : step.context.parentObject;
  }

  /** Step 5.1: `@property` without `@content` or `@datatype`, and no links. */
  propertySubjects(step: Step): Subjects {
    const newSubject = this.aboutSubject(step);
    if (!step.hasTypeof) {
      return {
        newSubject,
        currentObject: Option.none(),
        typedResource: Option.none(),
        skip: false,
      };
    }
    const typedResource =
      Option.isSome(step.about) || step.isRoot
        ? newSubject
        : step.isHeadOrBody
          ? step.context.parentObject
          : Option.orElse(this.firstResource(step.element, step.local), () =>
              Option.some<Resource>(this.blank()),
            );
    return { newSubject, currentObject: typedResource, typedResource, skip: false };
  }

  /** Step 5.2's subject when no attribute names one. */
  fallbackSubject(step: Step): Pick<Subjects, 'newSubject' | 'skip'> {
    const { context } = step;
    if (step.isRoot)
      return { newSubject: Option.some(Term.namedNode(step.local.base)), skip: false };
    if (step.hasTypeof && step.isHeadOrBody)
      return { newSubject: context.parentObject, skip: false };
    if (step.hasTypeof) return { newSubject: Option.some(this.blank()), skip: false };
    return {
      newSubject: context.parentObject,
      skip: Option.isSome(context.parentObject) && !step.hasProperty,
    };
  }

  /** Step 5.2: any other element without links. */
  resourceSubjects(step: Step): Subjects {
    const named = Option.isSome(step.about)
      ? step.about
      : this.firstResource(step.element, step.local);
    const { newSubject, skip } = Option.isSome(named)
      ? { newSubject: named, skip: false }
      : this.fallbackSubject(step);
    return {
      newSubject,
      currentObject: Option.none(),
      typedResource: step.hasTypeof ? newSubject : Option.none(),
      skip,
    };
  }

  /** Step 6: an element with `@rel` or `@rev`. */
  linkSubjects(step: Step): Subjects {
    const newSubject = this.aboutSubject(step);
    const found = this.firstResource(step.element, step.local);
    const currentObject =
      Option.isNone(found) && step.hasTypeof && Option.isNone(step.about)
        ? Option.some<Resource>(this.blank())
        : found;
    const typedResource = !step.hasTypeof
      ? Option.none()
      : Option.isSome(step.about)
        ? step.about
        : currentObject;
    return { newSubject, currentObject, typedResource, skip: false };
  }

  subjects(step: Step): Subjects {
    if (step.hasRelOrRev) return this.linkSubjects(step);
    return step.hasProperty && !has(step, 'content') && !has(step, 'datatype')
      ? this.propertySubjects(step)
      : this.resourceSubjects(step);
  }

  /** The role attribute (Role Attribute 1.0, section 4): terms are in the XHTML vocabulary. */
  roles(step: Step): void {
    if (!has(step, 'role')) return;
    const id = attributeOf(step.element, 'id');
    const subject: Resource = Option.isSome(id)
      ? Term.namedNode(Iri.resolve(`#${id.value}`, step.context.base))
      : this.blank();
    for (const token of tokens(get(step, 'role'))) {
      const role = token.includes(':')
        ? this.termOrCurieOrAbsoluteIri(token, step.local)
        : Option.some(Term.namedNode(XHV + token));
      if (Option.isSome(role)) this.emit(subject, ROLE, role.value);
    }
  }

  /** Steps 9 and 10 with a current object: the links themselves. */
  links(step: Step, subject: Resource, object: Resource, lists: ListMapping): void {
    const inlist = has(step, 'inlist');
    for (const predicate of step.rels) {
      if (inlist) listFor(lists, predicate).push(object);
      else this.emit(subject, predicate, object);
    }
    for (const predicate of step.revs) this.emit(object, predicate, subject);
  }

  /** Steps 9 and 10 without one: incomplete triples for the children to complete. */
  incompleteLinks(step: Step, lists: ListMapping): ReadonlyArray<Incomplete> {
    const inlist = has(step, 'inlist');
    return [
      ...step.rels.map((predicate): Incomplete =>
        inlist
          ? { predicate: Option.none(), direction: 'list', list: listFor(lists, predicate) }
          : { predicate: Option.some(predicate), direction: 'forward', list: [] },
      ),
      ...step.revs.map((predicate): Incomplete => ({
        predicate: Option.some(predicate),
        direction: 'reverse',
        list: [],
      })),
    ];
  }

  /** Step 11: the `@property` value, for each predicate. */
  properties(step: Step, subject: Resource, subjects: Subjects, lists: ListMapping): void {
    if (!step.hasProperty) return;
    const value = this.propertyValue(step, subjects.typedResource);
    const inlist = has(step, 'inlist');
    for (const predicate of this.predicates(get(step, 'property'), step.local)) {
      if (inlist) listFor(lists, predicate).push(value);
      else this.emit(subject, predicate, value);
    }
  }

  /** Step 12: the parent's incomplete triples, completed with the new subject. */
  complete(context: Context, subject: Resource): void {
    for (const triple of context.incomplete) {
      if (triple.direction === 'list') triple.list.push(subject);
      else if (Option.isSome(triple.predicate)) {
        if (triple.direction === 'forward') {
          this.emit(context.parentSubject, triple.predicate.value, subject);
        } else this.emit(subject, triple.predicate.value, context.parentSubject);
      }
    }
  }

  /** Step 7: the types. */
  emitTypes(step: Step, typedResource: Option.Option<Resource>): void {
    if (Option.isNone(typedResource)) return;
    for (const type of this.types(get(step, 'typeof'), step.local)) {
      this.emit(typedResource.value, RDF_TYPE, type);
    }
  }

  /** Steps 9 to 12 for an element with a new subject. */
  connect(
    step: Step,
    subject: Resource,
    subjects: Subjects,
    lists: ListMapping,
  ): Pick<Context, 'parentObject' | 'incomplete'> {
    let parentObject = subjects.currentObject;
    let incomplete: ReadonlyArray<Incomplete> = [];
    if (Option.isSome(parentObject)) {
      this.links(step, subject, parentObject.value, lists);
    } else if (!Array.isReadonlyArrayEmpty([...step.rels, ...step.revs])) {
      incomplete = this.incompleteLinks(step, lists);
      parentObject = Option.some(this.blank());
    }
    this.properties(step, subject, subjects, lists);
    if (!subjects.skip) this.complete(step.context, subject);
    return { parentObject, incomplete };
  }

  process(element: Html.HtmlElement, context: Context, isRoot: boolean, depth: number): void {
    if (depth > MAX_DEPTH) throw new TooDeep();
    const step = this.step(element, context, isRoot);
    const subjects = this.subjects(step);
    const { newSubject } = subjects;
    this.roles(step);
    this.emitTypes(step, subjects.typedResource);

    // 8. A new subject starts its own lists.
    const lists: ListMapping =
      Option.isSome(newSubject) && !sameResource(newSubject, context.parentObject)
        ? new Map()
        : context.lists;
    const linked = Option.match(newSubject, {
      onNone: () => ({ parentObject: subjects.currentObject, incomplete: [] }),
      onSome: (subject) => this.connect(step, subject, subjects, lists),
    });

    // 13. The children. Those describing a current object other than the new subject collect
    // `@inlist` values into that object's lists, not the new subject's (test 0226).
    const objectLists: Option.Option<readonly [Resource, ListMapping]> =
      !subjects.skip &&
      Option.isSome(linked.parentObject) &&
      !sameResource(linked.parentObject, newSubject)
        ? Option.some([linked.parentObject.value, new Map()])
        : Option.none();
    const child: Context = subjects.skip
      ? { ...step.local, lists }
      : {
          ...step.local,
          parentSubject: Option.getOrElse(newSubject, () => context.parentSubject),
          parentObject: Option.orElse(linked.parentObject, () =>
            Option.orElse(newSubject, () => Option.some(context.parentSubject)),
          ),
          incomplete: linked.incomplete,
          lists: Option.match(objectLists, { onNone: () => lists, onSome: ([, own]) => own }),
        };
    for (const node of element.children) {
      if (Html.isHtmlElement(node)) this.process(node, child, false, depth + 1);
    }

    // 14. Lists this element started.
    if (Option.isSome(objectLists)) this.emitLists(...objectLists.value);
    if (lists !== context.lists && Option.isSome(newSubject))
      this.emitLists(newSubject.value, lists);
  }

  emitLists(subject: Resource, lists: ListMapping): void {
    for (const { predicate, items } of lists.values()) this.emitList(subject, predicate, items);
  }

  emitList(subject: Resource, predicate: Term.NamedNode, items: ReadonlyArray<Value>): void {
    if (Array.isReadonlyArrayEmpty(items)) {
      this.emit(subject, predicate, RDF_NIL);
      return;
    }
    const nodes = items.map(() => this.blank());
    nodes.forEach((node, index) => {
      this.emit(node, RDF_FIRST, items[index] ?? RDF_NIL);
      this.emit(node, RDF_REST, nodes[index + 1] ?? RDF_NIL);
    });
    this.emit(subject, predicate, nodes[0] ?? RDF_NIL);
  }

  /** A literal in the element's language. */
  plain(value: string, context: Context): Term.Literal {
    return context.language === '' ? Term.literal(value) : Term.literal(value, context.language);
  }

  /** With `@datatype`: a typed literal, an XML or HTML literal, or (unresolved) a plain one. */
  typedValue(step: Step, datatype: string): Term.Literal {
    const text = Option.getOrElse(
      Option.orElse(attributeOf(step.element, 'content'), () =>
        attributeOf(step.element, 'datetime'),
      ),
      () => step.element.textContent,
    );
    const type =
      datatype.trim() === ''
        ? Option.none()
        : Option.filter(
            this.termOrCurieOrAbsoluteIri(datatype.trim(), step.local),
            Term.isNamedNode,
          );
    if (Option.isNone(type)) return this.plain(text, step.local);
    const iri = type.value.value;
    return iri === RDF_XML_LITERAL || iri === RDF_HTML
      ? Term.literal(this.serializeChildren(step.element), Term.namedNode(iri))
      : Term.literal(text, type.value);
  }

  /** A `datetime` attribute, or a `time` element's text, typed by its form. */
  timeValue(step: Step): Option.Option<Term.Literal> {
    const datetime = attributeOf(step.element, 'datetime');
    if (Option.isSome(datetime)) {
      return Option.some(
        Option.match(datetimeType(datetime.value), {
          onSome: (type) => Term.literal(datetime.value, type),
          onNone: () => this.plain(datetime.value, step.local),
        }),
      );
    }
    const { element } = step;
    if (element.name !== 'time' || element.namespace !== 'html') return Option.none();
    return Option.map(datetimeType(element.textContent), (type) =>
      Term.literal(element.textContent, type),
    );
  }

  propertyValue(step: Step, typedResource: Option.Option<Resource>): Value {
    const datatype = attributeOf(step.element, 'datatype');
    if (Option.isSome(datatype)) return this.typedValue(step, datatype.value);
    const content = attributeOf(step.element, 'content');
    if (Option.isSome(content)) return this.plain(content.value, step.local);
    const time = this.timeValue(step);
    if (Option.isSome(time)) return time.value;
    const resource = step.hasRelOrRev
      ? Option.none()
      : this.firstResource(step.element, step.local);
    if (Option.isSome(resource)) return resource.value;
    if (Option.isSome(typedResource) && !has(step, 'about')) return typedResource.value;
    return this.plain(step.element.textContent, step.local);
  }
}

const attributeOf = (element: Html.HtmlElement, name: string): Option.Option<string> => {
  const found = element.attributes.find((attribute) => attribute.qualifiedName === name);
  return found === undefined ? Option.none() : Option.some(found.value);
};

const sameResource = (left: Option.Option<Resource>, right: Option.Option<Resource>): boolean =>
  Option.isSome(left) &&
  Option.isSome(right) &&
  Term.isNamedNode(left.value) === Term.isNamedNode(right.value) &&
  left.value.value === right.value.value;

const listFor = (lists: ListMapping, predicate: Term.NamedNode): Array<Value> => {
  const known = lists.get(predicate.value);
  if (known !== undefined) return known.items;
  const items: Array<Value> = [];
  lists.set(predicate.value, { predicate, items });
  return items;
};

/** The first `<base href>` in the document, resolved against the given base. */
export const documentBase = (root: Html.HtmlElement, base: string): string => {
  const found = root
    .descendants('base', 'html')
    .find((descendant) => Option.isSome(descendant.attribute('href')));
  const href = found === undefined ? Option.none<string>() : found.attribute('href');
  const resolved = Option.isSome(href) ? Iri.resolve(href.value, base) : base;
  const hash = resolved.indexOf('#');
  return hash < 0 ? resolved : resolved.slice(0, hash);
};

const key = (term: Value): string => `${term._tag}|${term.value}`;
const tripleKey = (statement: Statement): string =>
  `${key(statement.subject)} ${statement.predicate.value} ${key(statement.object)}${
    Term.isLiteral(statement.object)
      ? `@${statement.object.language}^^${statement.object.datatype.value}`
      : ''
  }`;

const isPatternType = (statement: Statement): boolean =>
  statement.predicate.value === RDF_TYPE.value &&
  Term.isNamedNode(statement.object) &&
  statement.object.value === RDFA_PATTERN;

/** Copying state: the statements so far, their keys, and the patterns copied. */
interface Copying {
  readonly out: Array<Statement>;
  readonly seen: Set<string>;
  readonly copied: Set<string>;
  readonly patterns: ReadonlySet<string>;
}

/** Copies one pattern's statements onto the subject of `copy`; true if any were new. */
const copyPattern = (state: Copying, copy: Statement): boolean => {
  const pattern = key(copy.object);
  state.copied.add(pattern);
  let changed = false;
  for (const statement of state.out.filter(
    (value) => key(value.subject) === pattern && !isPatternType(value),
  )) {
    const added: Statement = {
      subject: copy.subject,
      predicate: statement.predicate,
      object: statement.object,
    };
    const tripleKeyText = tripleKey(added);
    if (state.seen.has(tripleKeyText)) continue;
    state.seen.add(tripleKeyText);
    state.out.push(added);
    changed = true;
  }
  return changed;
};

/** One pass over every `rdfa:copy`; true if it added a statement. */
const copyPass = (state: Copying): boolean => {
  let changed = false;
  const copies = state.out.filter(
    (statement) =>
      statement.predicate.value === RDFA_COPY && state.patterns.has(key(statement.object)),
  );
  for (const copy of copies) changed = copyPattern(state, copy) || changed;
  return changed;
};

/**
 * Property copying (HTML+RDFa 1.1, section 3.5): a subject that `rdfa:copy`s
 * an `rdfa:Pattern` takes the pattern's statements, and patterns that are
 * copied are removed with the `rdfa:copy` statements that name them.
 */
const copyProperties = (triples: ReadonlyArray<Statement>): ReadonlyArray<Statement> => {
  const state: Copying = {
    out: [...triples],
    seen: new Set(triples.map(tripleKey)),
    copied: new Set(),
    patterns: new Set(triples.filter(isPatternType).map((triple) => key(triple.subject))),
  };
  while (copyPass(state));
  return state.out.filter(
    (statement) =>
      !state.copied.has(key(statement.subject)) &&
      !(statement.predicate.value === RDFA_COPY && state.copied.has(key(statement.object))),
  );
};
/** Runs the processing sequence over a document's root element. */
export const process = (
  root: Html.HtmlElement,
  options: {
    readonly baseIri: string;
    readonly blankNodePrefix: string;
    readonly serializeChildren: (element: Html.HtmlElement) => string;
    /** `xml` for XML host languages (SVG, generic XML): no HTML rule applies. */
    readonly hostLanguage: 'html' | 'xml';
  },
): Output => {
  const processor = new Processor(
    options.blankNodePrefix,
    options.serializeChildren,
    options.hostLanguage === 'html',
    options.baseIri,
  );
  const base = documentBase(root, options.baseIri);
  processor.process(
    root,
    {
      base,
      parentSubject: Term.namedNode(base),
      parentObject: Option.none(),
      prefixes: initialPrefixes,
      terms: initialTerms,
      vocabulary: Option.none(),
      language: '',
      incomplete: [],
      lists: new Map(),
    },
    true,
    0,
  );
  return {
    triples: copyProperties(processor.triples),
    prefixes: processor.declared,
    messages: processor.messages,
  };
};

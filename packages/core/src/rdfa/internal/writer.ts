/**
 * Writes RDF as HTML+RDFa: one element per subject, with `about` and
 * `typeof`, and a child per other statement carrying `property`.
 */
import * as Html from '@thomasfosterau/effect-xml/Html';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Record from 'effect/Record';
import * as String from 'effect/String';
import * as PrefixMap from '../../PrefixMap.ts';
import * as Term from '../../Term.ts';
import { initialPrefixes } from './context.ts';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const LANG_STRING = `${RDF}langString`;
const MARKUP = new Set([`${RDF}HTML`, `${RDF}XMLLiteral`]);
const PREFIX_NAME = /^[A-Za-z][\w.-]*$/u;

/** Thrown for a statement HTML+RDFa cannot carry. */
export class Unrepresentable {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

export const attribute = (name: string, value: string) =>
  new Html.HtmlAttribute({ name, value, namespace: Option.none(), prefix: Option.none() });

export const element = (
  name: string,
  attributes: ReadonlyArray<Html.HtmlAttribute>,
  children: ReadonlyArray<Html.HtmlNode> = [],
) =>
  new Html.HtmlElement({
    namespace: 'html',
    name,
    attributes,
    children,
    content: Option.none(),
  });

/** Writes IRIs as CURIEs where the prefixes allow, and refuses those RDFa would misread. */
export class Names {
  readonly prefixes: PrefixMap.PrefixMap;
  readonly used = new Map<string, string>();
  readonly #inScope: ReadonlySet<string>;

  constructor(prefixes: PrefixMap.PrefixMap) {
    // RDFa prefixes are case-insensitive NCNames; `_` and the empty prefix mean other things.
    this.prefixes = PrefixMap.make(
      PrefixMap.entries(prefixes).filter(([prefix]) => PREFIX_NAME.test(prefix)),
    );
    this.#inScope = new Set([
      ...Record.keys(initialPrefixes),
      ...PrefixMap.entries(this.prefixes).map(([prefix]) => prefix.toLowerCase()),
    ]);
  }

  /** A CURIE for the IRI, if a prefix fits. */
  curie(iri: string): Option.Option<string> {
    return Option.flatMap(PrefixMap.compact(this.prefixes, iri), ([prefix, local]) => {
      if (local.startsWith('//')) return Option.none();
      this.used.set(prefix, iri.slice(0, iri.length - local.length));
      return Option.some(`${prefix}:${local}`);
    });
  }

  /** An absolute IRI as written, unless its scheme is a prefix in scope. */
  absolute(iri: string): string {
    const colon = iri.indexOf(':');
    const scheme = iri.slice(0, colon).toLowerCase();
    if (this.#inScope.has(scheme) && !iri.slice(colon + 1).startsWith('//'))
      throw new Unrepresentable(`<${iri}> would be read as a CURIE with the prefix ${scheme}`);
    return iri;
  }

  /** `property`, `typeof`, `datatype`: a CURIE or an absolute IRI. */
  predicate(iri: string): string {
    return Option.getOrElse(this.curie(iri), () => this.absolute(iri));
  }

  /** `about`, `resource`: a safe CURIE, a blank node or an absolute IRI. */
  resource(term: Term.NamedNode | Term.BlankNode): string {
    if (Term.isBlankNode(term)) return `[_:${term.value}]`;
    return Option.match(this.curie(term.value), {
      onSome: (curie) => `[${curie}]`,
      onNone: () => this.absolute(term.value),
    });
  }
}

const markup = (literal: Term.Literal) =>
  Html.parseDocumentFragment(literal.value, { context: 'div' }).pipe(
    Effect.mapError((saxError) => new Unrepresentable(saxError.message)),
  );

/** Runs a naming step, failing with what it cannot write. */
const attempt = <A>(write: () => A): Effect.Effect<A, Unrepresentable> =>
  Effect.try({
    try: write,
    catch: (entry) => {
      if (entry instanceof Unrepresentable) return entry;
      throw entry;
    },
  });

/** The attributes (and markup) for one statement's object. */
const objectAttributes = (
  names: Names,
  object: Term.Quad['object'],
): Effect.Effect<
  readonly [ReadonlyArray<Html.HtmlAttribute>, ReadonlyArray<Html.HtmlNode>],
  Unrepresentable
> => {
  if (Term.isTriple(object))
    return Effect.fail(new Unrepresentable('RDFa cannot write a triple term'));
  if (!Term.isLiteral(object))
    return attempt(() => [[attribute('resource', names.resource(object))], []] as const);
  if (Option.isSome(object.direction))
    return Effect.fail(
      new Unrepresentable(`RDFa cannot write a literal's base direction ("${object.value}")`),
    );
  const datatype = object.datatype.value;
  if (MARKUP.has(datatype))
    return Effect.flatMap(markup(object), (children) =>
      attempt(() => [[attribute('datatype', names.predicate(datatype))], children] as const),
    );
  return attempt(
    () =>
      [
        [
          attribute('content', object.value),
          ...(datatype === LANG_STRING
            ? [attribute('lang', object.language)]
            : datatype === XSD_STRING
              ? []
              : [attribute('datatype', names.predicate(datatype))]),
        ],
        [],
      ] as const,
  );
};

/** The child element for one statement about a subject. */
const statement = (
  names: Names,
  quad: Term.Quad,
): Effect.Effect<Html.HtmlElement, Unrepresentable> =>
  Effect.gen(function* () {
    const property = yield* attempt(() =>
      attribute('property', names.predicate(quad.predicate.value)),
    );
    const [attributes, children] = yield* objectAttributes(names, quad.object);

    return element('span', [property, ...attributes], children);
  });

/** The named type a statement gives, if it is an `rdf:type` one. */
const typeOf = (quad: Term.Quad): Option.Option<Term.NamedNode> =>
  quad.predicate.value === `${RDF}type` && Term.isNamedNode(quad.object)
    ? Option.some(quad.object)
    : Option.none();

/** A subject's element: `about`, `typeof` for its named types, a child per other statement. */
export const describe = (
  names: Names,
  subject: Term.NamedNode | Term.BlankNode,
  quads: ReadonlyArray<Term.Quad>,
  name: string,
): Effect.Effect<Html.HtmlElement, Unrepresentable> =>
  Effect.gen(function* () {
    const types = quads.flatMap((quad) => Option.toArray(typeOf(quad)));
    const rest = quads.filter((quad) => Option.isNone(typeOf(quad)));
    const about = yield* attempt(() => attribute('about', names.resource(subject)));
    const typed = yield* attempt(() =>
      Array.isReadonlyArrayNonEmpty(types)
        ? [attribute('typeof', types.map((type) => names.predicate(type.value)).join(' '))]
        : [],
    );
    const children = yield* Effect.forEach(rest, (quad) => statement(names, quad), {
      concurrency: 1,
    });

    return element(name, [about, ...typed], children);
  });

/** The `prefix` attribute value declaring the prefixes the names used. */
export const prefixAttribute = (names: Names): string =>
  Array.sort(
    globalThis.Array.from(names.used),
    Order.mapInput(String.Order, ([prefix]: readonly [string, string]) => prefix),
  )
    .map(([prefix, namespace]) => `${prefix}: ${namespace}`)
    .join(' ');

/**
 * Namespaces and strongly-typed vocabularies.
 *
 * ```ts
 * import { Namespace } from "@thomasfosterau/effect-rdf"
 *
 * const ex = Namespace.make("http://example.org/")
 * ex("alice") // NamedNode<"http://example.org/alice">
 *
 * const foaf = Namespace.vocabulary("http://xmlns.com/foaf/0.1/", ["name", "knows"])
 * foaf.name // NamedNode<"http://xmlns.com/foaf/0.1/name">
 * ```
 *
 * @since 0.1.0
 */
import { NamedNode } from './Term.ts';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';

/** Whether `node` is the IRI `iri`, with the IRI's type. */
const hasIri = <const Iri extends string>(node: NamedNode, iri: Iri): node is NamedNode<Iri> =>
  node.value === iri;

/**
 * A function that mints IRIs within a namespace.
 *
 * @since 0.1.0
 * @category models
 */
export interface Namespace<Base extends string> {
  <const Local extends string>(local: Local): NamedNode<`${Base}${Local}`>;
  readonly base: Base;
  readonly node: NamedNode<Base>;
  /** Whether an IRI belongs to this namespace. */
  readonly contains: (iri: string | NamedNode) => boolean;
  /** The local part of an IRI within this namespace, if it belongs to it. */
  readonly localName: (iri: string | NamedNode) => Option.Option<string>;
}

/**
 * @since 0.1.0
 * @category constructors
 */
export const make = <const Base extends string>(base: Base): Namespace<Base> => {
  const cache = MutableHashMap.empty<string, NamedNode>();
  const ns = <const Local extends string>(local: Local): NamedNode<`${Base}${Local}`> => {
    const iri: `${Base}${Local}` = `${base}${local}`;
    return Option.getOrElse(
      Option.filter(MutableHashMap.get(cache, local), (node) => hasIri(node, iri)),
      () => {
        const node = new NamedNode(iri);
        MutableHashMap.set(cache, local, node);
        return node;
      },
    );
  };
  const contains = (iri: string | NamedNode) =>
    (Predicate.isString(iri) ? iri : iri.value).startsWith(base);
  return Object.assign(ns, {
    base,
    node: new NamedNode(base),
    contains,
    localName: (iri: string | NamedNode) => {
      const value = Predicate.isString(iri) ? iri : iri.value;
      return value.startsWith(base) ? Option.some(value.slice(base.length)) : Option.none();
    },
  });
};

/**
 * A closed vocabulary: a namespace plus a fixed set of typed terms.
 *
 * @since 0.1.0
 * @category models
 */
export type Vocabulary<Base extends string, Terms extends string> = Namespace<Base> & {
  readonly [K in Terms]: NamedNode<`${Base}${K}`>;
} & { readonly terms: ReadonlyArray<Terms> };

/**
 * Creates a closed vocabulary with statically-known terms.
 *
 * @since 0.1.0
 * @category constructors
 */
export const vocabulary = <const Base extends string, const Terms extends string>(
  base: Base,
  terms: ReadonlyArray<Terms>,
): Vocabulary<Base, Terms> => {
  const ns = make(base);
  const props: PropertyDescriptorMap = {
    terms: { value: terms, enumerable: false },
  };
  terms.forEach((term) => {
    props[term] = { value: ns(term), enumerable: true };
  });
  // SAFETY: `props` defines one property per term in `Terms`.
  return Object.defineProperties(ns, props) as Vocabulary<Base, Terms>;
};

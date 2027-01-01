/**
 * Blank-node-aware dataset comparison (RDF graph isomorphism).
 *
 * Uses iterative signature refinement to partition blank nodes, then a
 * backtracking search over the (usually tiny) ambiguous classes.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import { dual } from 'effect/Function';
import * as Iterable from 'effect/Iterable';
import * as HashMap from 'effect/HashMap';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Dataset from './Dataset.ts';
import * as Term from './Term.ts';

/** Blank node labels, by blank node label. */
type Labels = Map<string, string>;

const fnv = (text: string): string => {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x5bd1e995);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
};

/** Appends the blank nodes of `term` (and of the triple terms inside it) to `out`, each once. */
const collectBlankNodes = (term: Term.Term, out: Array<string>): void => {
  if (Term.isBlankNode(term)) {
    if (!out.includes(term.value)) out.push(term.value);
  } else if (Term.isTriple(term)) {
    collectBlankNodes(term.subject, out);
    collectBlankNodes(term.object, out);
  }
};

/** The distinct blank nodes of a quad, in order of first occurrence. */
const quadBlankNodes = (quad: Term.Quad): ReadonlyArray<string> => {
  const out: Array<string> = [];
  collectBlankNodes(quad.subject, out);
  collectBlankNodes(quad.object, out);
  collectBlankNodes(quad.graph, out);
  return out;
};

const labelOf = (labels: Labels, node: string): string => labels.get(node) ?? '';

/**
 * A quad's signature for one of its blank nodes, compiled once: text, and in
 * between the indexes (into `Partition.nodes`) of the other blank nodes,
 * whose current labels each refinement round fills in. The node itself is
 * `@self`.
 */
type Template = ReadonlyArray<string | number>;

const compile = (
  term: Term.Term,
  self: string,
  index: Map<string, number>,
  out: Array<string | number>,
): void => {
  if (Term.isBlankNode(term)) {
    if (term.value === self) out.push('@self');
    else out.push(index.get(term.value) ?? '@');
  } else if (Term.isTriple(term)) {
    out.push('<<');
    compile(term.subject, self, index, out);
    out.push(` ${term.predicate.key} `);
    compile(term.object, self, index, out);
    out.push('>>');
  } else out.push(term.key);
};

const template = (quad: Term.Quad, self: string, index: Map<string, number>): Template => {
  const out: Array<string | number> = [];
  compile(quad.subject, self, index, out);
  out.push(` ${quad.predicate.key} `);
  compile(quad.object, self, index, out);
  out.push(' ');
  compile(quad.graph, self, index, out);
  return out;
};

/** A template with the blank nodes' labels filled in. */
const render = (target: Template, labels: ReadonlyArray<string>): string => {
  let out = '';
  for (const part of target) out += Predicate.isString(part) ? part : `@${labels[part] ?? ''}`;
  return out;
};

/** `Array.sort` by `Order.String`, without a call per comparison. */
const sortStrings = (values: Array<string>): Array<string> =>
  values.length < 2 ? values : values.toSorted();

interface Partition {
  readonly nodes: ReadonlyArray<string>;
  readonly labels: Labels;
  readonly byNode: Map<string, Array<Term.Quad>>;
}

/** The quads a blank node occurs in. */
const quadsOf = (partition: Partition, node: string): ReadonlyArray<Term.Quad> =>
  partition.byNode.get(node) ?? [];

const refine = (quads: ReadonlyArray<Term.Quad>): Partition => {
  const byNode = new Map<string, Array<Term.Quad>>();
  quads.forEach((quad) => {
    quadBlankNodes(quad).forEach((quadBlankNode) => {
      const list = Option.fromUndefinedOr(byNode.get(quadBlankNode));
      if (Option.isSome(list)) list.value.push(quad);
      else byNode.set(quadBlankNode, [quad]);
    });
  });
  const nodes = Array.fromIterable(byNode.keys());
  const index = new Map(nodes.map((node, position) => [node, position] as const));
  const templates = nodes.map((node) =>
    (byNode.get(node) ?? []).map((quad) => template(quad, node, index)),
  );
  let labels: ReadonlyArray<string> = nodes.map(() => '');
  let classes = 1;
  // Refine until the number of classes stops growing (at most one round per node)
  for (let round = 0; round <= nodes.length; round++) {
    const current = labels;
    const next = templates.map((ts, position) =>
      fnv(
        `${current[position] ?? ''}|${sortStrings(ts.map((target) => render(target, current))).join('\n')}`,
      ),
    );
    const nextClasses = new Set(next).size;
    labels = next;
    if (nextClasses === classes) break;
    classes = nextClasses;
  }
  const final = labels;
  return {
    nodes,
    labels: new Map(nodes.map((node, position) => [node, final[position] ?? ''] as const)),
    byNode,
  };
};

/** `q` with its blank nodes renamed by `mapping` (those it does not map are kept). */
const renameBlankNodes = (quad: Term.Quad, mapping: Labels): Term.Quad =>
  Term.mapTerms(quad, (target) =>
    Term.isBlankNode(target)
      ? new Term.BlankNode(mapping.get(target.value) ?? target.value)
      : target,
  );

/**
 * The key `term` has once its blank nodes are renamed by `mapping`.
 *
 * @internal
 */
export const renamedKey = (term: Term.Term, mapping: Labels): string => {
  if (Term.isBlankNode(term)) return `_:${mapping.get(term.value) ?? term.value}`;
  if (!Term.isTriple(term) || !Term.hasBlankNodes(term)) return term.key;
  return Term.mapTerms(term, (target) =>
    Term.isBlankNode(target)
      ? new Term.BlankNode(mapping.get(target.value) ?? target.value)
      : target,
  ).key;
};

const rename = (quad: Term.Quad, mapping: Labels): string => renameBlankNodes(quad, mapping).key;

/** The blank nodes of a partition grouped by label, in order. */
const groupsOf = (partition: Partition): Map<string, Array<string>> => {
  const groups = new Map<string, Array<string>>();
  partition.nodes.forEach((node) => {
    const labelOfText = labelOf(partition.labels, node);
    const group = Option.fromUndefinedOr(groups.get(labelOfText));
    if (Option.isSome(group)) group.value.push(node);
    else groups.set(labelOfText, [node]);
  });
  return groups;
};

/** The class of `node`: the nodes of `groups` with its label in `labels`. */
const classOf = (
  groups: Map<string, ReadonlyArray<string>>,
  labels: Labels,
  node: string,
): ReadonlyArray<string> => groups.get(labelOf(labels, node)) ?? [];

/**
 * The public result of `bijection`: an immutable `HashMap`, copied once
 * from the search's mutable map at the end.
 */
const toHashMap = (mapping: Labels): HashMap.HashMap<string, string> =>
  HashMap.fromIterable(mapping);

/**
 * Finds a blank node bijection from `self` to `that` under which the two
 * datasets are equal, if one exists.
 *
 * @since 0.1.0
 * @category isomorphism
 */
export const bijection = (
  self: Dataset.Dataset,
  that: Dataset.Dataset,
): Option.Option<HashMap.HashMap<string, string>> => {
  if (self.size !== that.size) return Option.none();
  const aBlank: Array<Term.Quad> = [];
  const groundMissing = Iterable.some(self, (quad) => {
    if (!Term.hasBlankNodes(quad)) return !Dataset.has(that, quad);
    aBlank.push(quad);
    return false;
  });
  if (groundMissing) return Option.none();
  const bBlank = Array.filter(Array.fromIterable(that), (quad) => Term.hasBlankNodes(quad));
  if (aBlank.length !== bBlank.length) return Option.none();
  if (Array.isReadonlyArrayEmpty(aBlank)) return Option.some(toHashMap(new Map()));

  const firstPartition = refine(aBlank);
  const secondPartition = refine(bBlank);
  if (firstPartition.nodes.length !== secondPartition.nodes.length) return Option.none();

  const groupsB = groupsOf(secondPartition);
  const groupsA = groupsOf(firstPartition);
  const sameClasses = !Iterable.some(
    groupsA,
    ([line, gradients]) =>
      !Option.exists(
        Option.fromUndefinedOr(groupsB.get(line)),
        (gb) => gb.length === gradients.length,
      ),
  );
  if (!sameClasses) return Option.none();

  const target = new Set(bBlank.map((quad) => quad.key));
  const mapping: Labels = new Map();
  const used = new Set<string>();
  // Assign unambiguous nodes first, then search the rest smallest class first.
  const order = Array.sort(
    firstPartition.nodes,
    Order.mapInput(
      Order.Number,
      (text: string) => classOf(groupsA, firstPartition.labels, text).length,
    ),
  );

  const consistent = (node: string): boolean =>
    !quadsOf(firstPartition, node).some((quad) => {
      const complete = quadBlankNodes(quad).every((quadBlankNode) => mapping.has(quadBlankNode));
      return complete && !target.has(rename(quad, mapping));
    });

  // Iterative depth-first search (graphs can have many thousands of blank nodes).
  const cursors: Array<number> = [0];
  let found = false;
  for (;;) {
    const difference = cursors.length - 1;
    const node = order[difference];
    if (difference < 0 || node === undefined) {
      // The search is exhausted, or every node is assigned
      found = difference === order.length;
      break;
    }
    const candidates = classOf(groupsB, firstPartition.labels, node);
    const previous = Option.fromUndefinedOr(mapping.get(node));
    if (Option.isSome(previous)) {
      mapping.delete(node);
      used.delete(previous.value);
    }
    let next = cursors[difference] ?? 0;
    let advanced = false;
    for (;;) {
      const candidate = candidates[next];
      if (candidate === undefined) break;
      next++;
      if (used.has(candidate)) continue;
      mapping.set(node, candidate);
      used.add(candidate);
      if (consistent(node)) {
        advanced = true;
        break;
      }
      mapping.delete(node);
      used.delete(candidate);
    }
    cursors[difference] = next;
    if (advanced) cursors.push(0);
    else cursors.pop();
  }
  return found ? Option.some(toHashMap(mapping)) : Option.none();
};

/**
 * Whether two datasets are isomorphic: equal up to a consistent renaming of
 * blank nodes.
 *
 * @since 0.1.0
 * @category isomorphism
 */
export const isomorphic: {
  (that: Dataset.Dataset): (self: Dataset.Dataset) => boolean;
  (self: Dataset.Dataset, that: Dataset.Dataset): boolean;
} = dual(2, (self: Dataset.Dataset, that: Dataset.Dataset): boolean =>
  Option.isSome(bijection(self, that)),
);

/**
 * The labels `relabel` gives the blank nodes of a dataset, by their own.
 *
 * @internal
 */
export const relabeling = (self: globalThis.Iterable<Term.Quad>, prefix: string): Labels => {
  const { nodes, labels } = refine(globalThis.Array.from(self).filter(Term.hasBlankNodes));
  const sorted = Array.sort(
    nodes,
    Order.mapInput(Order.String, (text: string) => labelOf(labels, text)),
  );
  return new Map(sorted.map((name, index) => [name, `${prefix}${index}`] as const));
};

/**
 * Relabels blank nodes in a dataset with fresh labels `prefix0`, `prefix1`,
 * … in a deterministic order derived from their structural signatures.
 *
 * Isomorphic datasets without automorphic blank nodes yield identical
 * results; this is not a full canonicalisation algorithm. For one, use
 * `Canonicalization` from `@thomasfosterau/effect-rdf/canonicalization`.
 *
 * @since 0.1.0
 * @category isomorphism
 */
export const relabel = (self: Dataset.Dataset, prefix = 'c'): Dataset.Dataset => {
  const mapping = relabeling(self, prefix);
  return mapping.size === 0
    ? self
    : Dataset.mapInjective(self, (quad) => renameBlankNodes(quad, mapping));
};

/**
 * Isomorphism of N3 formulas.
 *
 * Two formulas are isomorphic when they are equal up to a consistent
 * renaming of blank nodes and of variables (alpha-equivalence). Unlike the
 * core RDF isomorphism, blank nodes and variables may occur in any position
 * (including predicates), and the comparison recurses into nested formulas.
 *
 * Well-formed explicit RDF lists (`rdf:first`/`rdf:rest` chains of blank
 * nodes) are normalised to collections first, so `( 1 2 )` is isomorphic to
 * the equivalent blank node chain produced by RDF-only syntaxes such as
 * N-Triples.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import { dual } from 'effect/Function';
import * as Iterable from 'effect/Iterable';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import { rdf } from '../Vocab.ts';
import * as Guards from './internal/guards.ts';
import * as Lists from './internal/lists.ts';
import * as Model from './Model.ts';

// A flattened formula: 4-tuples (subject, predicate, object, graph) of atoms.
// Atoms are either fixed (`=` + canonical key) or relabelable nodes
// (`b:` blank node, `v:` variable, `f:` formula, `l:` collection). Formulas
// and collections without blank nodes or variables are fixed atoms.
type Tuple = readonly [string, string, string, string];

const isNode = (atom: string): boolean => atom.charCodeAt(0) !== 0x3d; /* = */
const kindOf = (atom: string): string => atom.slice(0, 2);

const RDF_FIRST = rdf.first.value;
const RDF_REST = rdf.rest.value;
const RDF_NIL = `=${rdf.nil.key}`;

/** The separator of the atoms in a tuple's key (no atom contains it). */
const SEP = '\u0001';

/** Whether a term contains a blank node or a variable (in any nested formula or collection). */
const hasNodes = (target: Model.N3Term | Model.Statement): boolean =>
  target instanceof Model.Statement
    ? hasNodes(target.subject) || hasNodes(target.predicate) || hasNodes(target.object)
    : target instanceof Model.Formula
      ? target.statements.some(hasNodes)
      : target instanceof Model.Collection
        ? target.items.some(hasNodes)
        : Guards.isBlankNode(target) || Guards.isVariable(target);

/** Counts the occurrences of each blank node label (plain refinements: it visits every term). */
const countBlanks = (self: Model.N3Term | Model.Statement, out: Map<string, number>): void => {
  if (self instanceof Model.Statement) {
    countBlanks(self.subject, out);
    countBlanks(self.predicate, out);
    countBlanks(self.object, out);
  } else if (self instanceof Model.Formula) {
    self.statements.forEach((st) => countBlanks(st, out));
  } else if (self instanceof Model.Collection) {
    self.items.forEach((item) => countBlanks(item, out));
  } else if (Guards.isBlankNode(self)) {
    Lists.increment(out, self.value);
  }
};

/**
 * Rewrites well-formed `rdf:first`/`rdf:rest` chains of blank nodes into
 * collections, so that explicit RDF lists compare equal to `( … )`.
 */
const normalizeLists = (root: Model.Formula): Model.Formula => {
  const occ = new Map<string, number>();
  countBlanks(root, occ);
  const normalizeFormula = (formula: Model.Formula): Model.Formula => {
    const first = new Map<string, Array<Model.Statement>>();
    const rest = new Map<string, Array<Model.Statement>>();
    const other = new Map<string, number>();
    const restTargets = MutableHashSet.empty<string>();
    formula.statements.forEach((st) => {
      if (!Guards.isBlankNode(st.subject)) return;
      const firstValue = st.subject.value;
      const secondValue = Guards.isNamedNode(st.predicate) ? st.predicate.value : '';
      if (secondValue === RDF_FIRST) Lists.append(first, firstValue, st);
      else if (secondValue === RDF_REST) Lists.append(rest, firstValue, st);
      else Lists.increment(other, firstValue);
      if (secondValue === RDF_REST && Guards.isBlankNode(st.object)) {
        MutableHashSet.add(restTargets, st.object.value);
      }
    });
    // A cell: one `rdf:first` and one `rdf:rest`; after the head, used only by the list
    const cellOf = (label: string, isHead: boolean): Option.Option<Lists.Cell<Model.Statement>> =>
      !isHead && (Lists.count(other, label) > 0 || Lists.count(occ, label) !== 3)
        ? Option.none()
        : Option.zipWith(Lists.single(first, label), Lists.single(rest, label), (left, right) => [
            left,
            right,
          ]);
    const heads = new Map<string, Array<Model.N3Term>>();
    const consumed = new WeakSet<Model.Statement>();
    first.forEach((_, h) => {
      if (MutableHashSet.has(restTargets, h) || Option.isNone(cellOf(h, true))) return;
      const countValue = Lists.count(other, h);
      const total = Lists.count(occ, h);
      if (!(countValue === 0 ? total <= 3 : total === 2 + countValue)) return;
      const cells = Lists.followList(h, cellOf);
      if (Option.isSome(cells)) Lists.record(heads, consumed, h, cells.value);
    });
    const term = (n3Term: Model.N3Term): Model.N3Term => normalizeTerm(n3Term, heads);
    return new Model.Formula(
      formula.statements
        .filter((st) => !consumed.has(st))
        .map((st) => new Model.Statement(term(st.subject), term(st.predicate), term(st.object))),
    );
  };
  // Plain refinements rather than `Match`: it runs for every term.
  const normalizeTerm = (
    n3Term: Model.N3Term,
    heads: Map<string, Array<Model.N3Term>>,
  ): Model.N3Term => {
    if (Guards.isBlankNode(n3Term)) {
      const items = heads.get(n3Term.value);
      return items === undefined
        ? n3Term
        : Array.isReadonlyArrayEmpty(items)
          ? rdf.nil
          : new Model.Collection(items.map((item) => normalizeTerm(item, heads)));
    }
    if (n3Term instanceof Model.Collection) {
      return Array.isReadonlyArrayEmpty(n3Term.items)
        ? rdf.nil
        : new Model.Collection(n3Term.items.map((item) => normalizeTerm(item, heads)));
    }
    return n3Term instanceof Model.Formula ? normalizeFormula(n3Term) : n3Term;
  };
  return normalizeFormula(root);
};

const flatten = (self: Model.Formula): Array<Tuple> => {
  const out = new Map<string, Tuple>();
  let counter = 0;
  const formulaNodes = new Map<string, string>();
  const add = (tuple: Tuple) => out.set(tuple.join(SEP), tuple);
  // Plain refinements rather than `Match`: it runs for every term.
  const atom = (n3Term: Model.N3Term): string => {
    if (Guards.isBlankNode(n3Term)) return `b:${n3Term.value}`;
    if (Guards.isVariable(n3Term)) return `v:${n3Term.value}`;
    if (n3Term instanceof Model.Collection) {
      if (Array.isReadonlyArrayEmpty(n3Term.items)) return RDF_NIL;
      if (!hasNodes(n3Term)) return `=${n3Term.key}`;
      const line = `l:${counter++}`;
      n3Term.items.forEach((item, index) => add([line, `=#${index}`, atom(item), '=list']));
      add([line, '=length', `=${n3Term.items.length}`, '=list']);
      return line;
    }
    if (n3Term instanceof Model.Formula) {
      if (!hasNodes(n3Term)) return `=${n3Term.key}`;
      // Formulas are values: equal formulas share one node.
      const known = formulaNodes.get(n3Term.key);
      if (known !== undefined) return known;
      const text = `f:${counter++}`;
      formulaNodes.set(n3Term.key, text);
      statements(n3Term, text);
      return text;
    }
    return `=${n3Term.key}`;
  };
  const statements = (formula: Model.Formula, graph: string) => {
    formula.statements.forEach((st) => {
      add([atom(st.subject), atom(st.predicate), atom(st.object), graph]);
    });
  };
  statements(normalizeLists(self), '=');
  return Array.fromIterable(out.values());
};

const hashString = (text: string): number => {
  let step = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    step = Math.imul(step ^ text.charCodeAt(index), 0x01000193);
  }
  return step >>> 0;
};

const mix = (h: number, value: number): number => {
  let product = Math.imul(h ^ value, 0x5bd1e995);
  product ^= product >>> 15;
  return Math.imul(product, 0x27d4eb2d) >>> 0;
};

/** The tuples' nodes, indexed in order of first occurrence, with their stable colours. */
interface Partition {
  readonly tuples: ReadonlyArray<Tuple>;
  readonly nodes: ReadonlyArray<string>;
  readonly colour: Uint32Array;
  /** Per node: the indices of the tuples it occurs in. */
  readonly byNode: ReadonlyArray<ReadonlyArray<number>>;
  /** Per tuple position: the index of its node (>= 0), or -1 for a fixed atom. */
  readonly nodeAt: Int32Array;
}

/** The number of distinct colours in a colouring. */
const countClasses = (coefficients: Uint32Array): number => {
  const sorted = coefficients.toSorted();
  return sorted.reduce(
    (count, value, index) => (index === 0 || value !== sorted[index - 1] ? count + 1 : count),
    0,
  );
};

/**
 * Iterative colour refinement: a node's colour is repeatedly refined by the
 * (multiset of) tuples it occurs in, and its positions in them, until the
 * partition is stable.
 */
const refine = (tuples: ReadonlyArray<Tuple>): Partition => {
  const index = new Map<string, number>();
  const nodes: Array<string> = [];
  const byNode: Array<Array<number>> = [];
  const fixed = new Map<string, number>();
  const nT = tuples.length;
  // Per tuple position: node index (>= 0) or -1, and the fixed hash.
  const nodeAt = new Int32Array(nT * 4);
  const fixedAt = new Uint32Array(nT * 4);
  // Per node: the tuples it occurs in, with the bitmask of its positions in each.
  const occurrences: Array<Array<readonly [tuple: number, mask: number]>> = [];
  tuples.forEach((tuple, ti) => {
    // The distinct nodes of the tuple, in order, with their position masks.
    const seen: Array<number> = [];
    const masks: Array<number> = [];
    tuple.forEach((line, position) => {
      if (!isNode(line)) {
        let step = fixed.get(line);
        if (step === undefined) {
          step = hashString(line);
          fixed.set(line, step);
        }
        nodeAt[ti * 4 + position] = -1;
        fixedAt[ti * 4 + position] = step;
        return;
      }
      let count = index.get(line);
      if (count === undefined) {
        count = nodes.length;
        index.set(line, count);
        nodes.push(line);
        byNode.push([]);
        occurrences.push([]);
      }
      nodeAt[ti * 4 + position] = count;
      const found = seen.indexOf(count);
      if (found < 0) {
        seen.push(count);
        masks.push(1 << position);
      } else masks[found] = (masks[found] ?? 0) | (1 << position);
    });
    seen.forEach((count, innerIndex) => {
      byNode[count]?.push(ti);
      occurrences[count]?.push([ti, masks[innerIndex] ?? 0]);
    });
  });
  const nN = nodes.length;
  let colour = Uint32Array.from(nodes, (line) => hashString(kindOf(line)));
  let classes = countClasses(colour);
  const tupleHash = new Uint32Array(nT);
  const valueAt = (position: number): number => {
    const nodeAtEntry = nodeAt[position] ?? -1;
    return nodeAtEntry >= 0 ? (colour[nodeAtEntry] ?? 0) : (fixedAt[position] ?? 0);
  };
  for (let round = 0; round <= nN && classes < nN; round++) {
    tupleHash.forEach((_, ti) => {
      const at = ti * 4;
      tupleHash[ti] = mix(
        mix(mix(mix(7, valueAt(at)), valueAt(at + 1)), valueAt(at + 2)),
        valueAt(at + 3),
      );
    });
    const next = Uint32Array.from(occurrences, (occ, count) =>
      mix(
        colour[count] ?? 0,
        occ.reduce((acc, [ti, mask]) => (acc + mix(tupleHash[ti] ?? 0, mask)) >>> 0, 0),
      ),
    );
    const nextClasses = countClasses(next);
    colour = next;
    if (nextClasses === classes) break;
    classes = nextClasses;
  }
  return { tuples, nodes, colour, byNode, nodeAt };
};

const tupleKey = (tuple: Tuple): string => tuple.join(SEP);

/** Groups a partition's nodes (by index, in order) by their colour. */
const groupByColour = (partition: Partition): Map<number, Array<number>> => {
  const groups = new Map<number, Array<number>>();
  partition.colour.forEach((colourEntry, index) => {
    const group = groups.get(colourEntry);
    if (group === undefined) groups.set(colourEntry, [index]);
    else group.push(index);
  });
  return groups;
};

const noNodes: ReadonlyArray<number> = [];

/**
 * A renaming of the nodes of `a` to those of `b` under which the tuples are
 * the same, as `[node of a, node of b]` pairs: those mapped directly, in
 * order of first occurrence, then those found by backtracking.
 */
const bijectionTuples = (
  left: ReadonlyArray<Tuple>,
  right: ReadonlyArray<Tuple>,
): Option.Option<ReadonlyArray<readonly [string, string]>> => {
  if (left.length !== right.length) return Option.none();
  const target = new Map<string, boolean>();
  right.forEach((tuple) => target.set(tupleKey(tuple), true));
  const targets = target;
  const aNodes: Array<Tuple> = [];
  const fixedFound = left.every((tuple) => {
    if (!tuple.some(isNode)) return targets.has(tupleKey(tuple));
    aNodes.push(tuple);
    return true;
  });
  if (!fixedFound) return Option.none();
  const bNodes = right.filter((tuple) => tuple.some(isNode));
  if (aNodes.length !== bNodes.length) return Option.none();
  if (Array.isReadonlyArrayEmpty(aNodes)) return Option.some([]);

  const pa = refine(aNodes);
  const pb = refine(bNodes);
  if (pa.nodes.length !== pb.nodes.length) return Option.none();
  const groupsA = groupByColour(pa);
  const groupsB = groupByColour(pb);
  const candidatesOf = (count: number): ReadonlyArray<number> =>
    groupsB.get(pa.colour[count] ?? 0) ?? noNodes;
  if (Iterable.some(groupsA, ([code, group]) => groupsB.get(code)?.length !== group.length)) {
    return Option.none();
  }

  // Per node of `a`: the index of the node of `b` it is mapped to, or -1.
  const mapping = new Int32Array(pa.nodes.length).fill(-1);
  const used = new Uint8Array(pb.nodes.length);
  /** Position `p` of tuple `t` under the mapping (`''` while its node is unmapped). */
  const mapped = (tuple: Tuple, position: number): string => {
    const nodeAtEntry = pa.nodeAt[position] ?? -1;
    const atom = tuple[position & 3] ?? '';
    if (nodeAtEntry < 0) return atom;
    const mappingEntry = mapping[nodeAtEntry] ?? -1;
    return mappingEntry < 0 ? '' : (pb.nodes[mappingEntry] ?? '');
  };
  const consistent = (node: number): boolean =>
    (pa.byNode[node] ?? noNodes).every((ti) => {
      const tuple = pa.tuples[ti] ?? emptyTuple;
      const at = ti * 4;
      const firstMappedText = mapped(tuple, at);
      const secondMappedText = mapped(tuple, at + 1);
      const thirdMappedText = mapped(tuple, at + 2);
      const fourthMappedText = mapped(tuple, at + 3);
      // Tuples with a node still unmapped are checked once it is
      if (
        firstMappedText === '' ||
        secondMappedText === '' ||
        thirdMappedText === '' ||
        fourthMappedText === ''
      )
        return true;
      return targets.has(
        `${firstMappedText}${SEP}${secondMappedText}${SEP}${thirdMappedText}${SEP}${fourthMappedText}`,
      );
    });
  // Nodes in singleton classes are mapped directly.
  const direct: Array<number> = [];
  const ambiguous: Array<number> = [];
  pa.nodes.forEach((_, count) => {
    const candidates = candidatesOf(count);
    const only = candidates[0] ?? 0;
    if (candidates.length === 1) {
      mapping[count] = only;
      used[only] = 1;
      direct.push(count);
    } else ambiguous.push(count);
  });
  if (!direct.every(consistent)) return Option.none();
  // Iterative backtracking over the ambiguous nodes, smallest classes first.
  const order = Array.sort(
    ambiguous,
    Order.mapInput(
      Order.Number,
      (count: number) => groupsA.get(pa.colour[count] ?? 0)?.length ?? 0,
    ),
  );
  const next = new Int32Array(order.length);
  let index = 0;
  while (index >= 0 && index < order.length) {
    const node = order[index] ?? 0;
    const previous = mapping[node] ?? -1;
    if (previous >= 0) {
      mapping[node] = -1;
      used[previous] = 0;
    }
    const candidates = candidatesOf(node);
    let found = false;
    for (;;) {
      const nextEntry = next[index] ?? 0;
      if (nextEntry >= candidates.length) break;
      next[index] = nextEntry + 1;
      const candidate = candidates[nextEntry] ?? 0;
      if (used[candidate] === 1) continue;
      mapping[node] = candidate;
      used[candidate] = 1;
      if (consistent(node)) {
        found = true;
        break;
      }
      mapping[node] = -1;
      used[candidate] = 0;
    }
    if (found) index++;
    else {
      next[index] = 0;
      index--;
    }
  }
  if (index !== order.length) return Option.none();
  const pair = (count: number): readonly [string, string] => [
    pa.nodes[count] ?? '',
    pb.nodes[mapping[count] ?? 0] ?? '',
  ];
  return Option.some(Array.appendAll(direct.map(pair), order.map(pair)));
};

const emptyTuple: Tuple = ['', '', '', ''];

/** Renders an internal `b:` / `v:` node key as `_:label` / `?name`. */
const renderNode = (line: string) =>
  line.startsWith('b:') ? `_:${line.slice(2)}` : `?${line.slice(2)}`;

/**
 * Finds a renaming of blank nodes and variables from `self` to `that` under
 * which the two formulas are equal. Keys of the returned map are
 * `_:label` / `?name` of `self`, values those of `that` (nodes generated for
 * collections and nested formulas are omitted).
 *
 * @since 0.1.0
 * @category isomorphism
 */
export const bijection = (
  self: Model.Formula,
  that: Model.Formula,
): Option.Option<ReadonlyMap<string, string>> =>
  Option.map(bijectionTuples(flatten(self), flatten(that)), (pairs) => {
    const out = new Map<string, string>();
    pairs.forEach(([key, value]) => {
      if (!key.startsWith('l:') && !key.startsWith('f:'))
        out.set(renderNode(key), renderNode(value));
    });
    return out;
  });

/**
 * Whether two formulas are isomorphic: equal up to a consistent renaming of
 * blank nodes and variables, recursively through nested formulas.
 *
 * @since 0.1.0
 * @category isomorphism
 */
export const isomorphic: {
  (that: Model.Formula): (self: Model.Formula) => boolean;
  (self: Model.Formula, that: Model.Formula): boolean;
} = dual(2, (self: Model.Formula, that: Model.Formula): boolean =>
  Option.isSome(bijectionTuples(flatten(self), flatten(that))),
);

/**
 * Reads what holds in the model a tableau found. What does not hold in one
 * model is not entailed, which settles most questions without a proof.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Option from 'effect/Option';
import { BOTTOM, type Concept, Kind, TOP } from './knowledge.ts';
import * as Ranges from './ranges.ts';
import type { Node, Tableau } from './tableau.ts';

/**
 * Whether something holds in a model, as far as the graph says.
 *
 * @internal
 */
export type Truth = 'True' | 'False' | 'Unknown';

const not = (truth: Truth): Truth =>
  truth === 'True' ? 'False' : truth === 'False' ? 'True' : 'Unknown';

const every = (truths: ReadonlyArray<Truth>): Truth =>
  truths.includes('False') ? 'False' : truths.includes('Unknown') ? 'Unknown' : 'True';

/**
 * What a role leads to from a node.
 *
 * @internal
 */
export interface Reach {
  /** The nodes reached, and whether each is reached in every model. */
  readonly nodes: ReadonlyMap<number, boolean>;
  /** Whether the model holds nothing more than these. */
  readonly isComplete: boolean;
}

/**
 * Follows an automaton of the role box from a node.
 *
 * @internal
 */
export const reach = (tableau: Tableau, from: Node, automaton: number, start = 0): Reach => {
  const { moves, final } = tableau.kb.automata[automaton] ?? { moves: [], final: [] };
  const cutShort = tableau.cutShort();
  const nodes = new Map<number, boolean>();
  const seen = new Map<string, boolean>();
  let isComplete = true;
  const stack: Array<readonly [node: Node, state: number, isCertain: boolean]> = [
    [from, start, true],
  ];
  for (;;) {
    const next = stack.pop();
    if (next === undefined) break;
    const [node, state, isCertain] = next;
    const key = `${node.id} ${state}`;
    // Seen again it matters only if now certain.
    if (seen.get(key) === true || seen.get(key) === isCertain) continue;
    seen.set(key, isCertain);
    if (final[state] === true) nodes.set(node.id, isCertain || nodes.get(node.id) === true);
    const outgoing = moves[state] ?? [];
    if (Array.isReadonlyArrayNonEmpty(outgoing) && cutShort.has(node.id)) isComplete = false;
    outgoing.forEach(({ role, to }) =>
      tableau
        .neighbours(node, role)
        .forEach(([other, isCertainEdge]) => stack.push([other, to, isCertain && isCertainEdge])),
    );
  }
  return { nodes, isComplete };
};

/** How a count of members, with some in doubt, compares with what is asked for. */
const atLeast = (count: number, truths: ReadonlyArray<Truth>, isComplete: boolean): Truth => {
  const certain = truths.filter((truth) => truth === 'True').length;
  if (certain >= count) return 'True';
  const possible = truths.filter((truth) => truth !== 'False').length;
  return isComplete && possible < count ? 'False' : 'Unknown';
};

type Test = (tableau: Tableau, node: Node, concept: Concept) => Truth;

const isConstantIn: Test = (tableau, node, { value }) =>
  Option.match(tableau.constant(node), {
    onNone: () => 'Unknown',
    onSome: (constant) => {
      const atom = tableau.kb.atoms[value];
      return atom !== undefined && Ranges.contains(atom, constant.value) ? 'True' : 'False';
    },
  });

const isIndividual: Test = (tableau, node, { value }) => {
  const root = tableau.roots.get(value);
  if (root === undefined) return 'Unknown';
  return tableau.resolve(root).id === node.id ? 'True' : 'False';
};

const allHold: Test = (tableau, node, { value, role, filler }) => {
  const { nodes, isComplete } = reach(tableau, node, role, value);
  const against = [...nodes.keys()].map((id) => not(holds(tableau, tableau.resolve(id), filler)));
  return not(atLeast(1, against, isComplete));
};

const enoughHold: Test = (tableau, node, { value, role, filler }) => {
  // One is found through the complement, which follows what the role is made of.
  if (value === 1)
    return not(
      allHold(tableau, node, tableau.kb.get(tableau.kb.not(tableau.kb.min(1, role, filler)))),
    );
  // Two data nodes may have one value.
  if (tableau.kb.isDataRole[role] === true) return 'Unknown';
  const members = tableau.neighbours(node, role).map(([other]) => holds(tableau, other, filler));
  return atLeast(value, members, !tableau.cutShort().has(node.id));
};

const partsHold: Test = (tableau, node, { parts }) =>
  every(parts.map((part) => holds(tableau, node, part)));

const isLooped: Test = (_, node, { role }) =>
  node.edges.get(node.id)?.has(role) === true ? 'True' : 'False';

/** Whether a kind of concept is told by its complement. */
const isNegative = (kind: number): boolean =>
  kind === Kind.NotName ||
  kind === Kind.NotNominal ||
  kind === Kind.NotData ||
  kind === Kind.NotSelf ||
  kind === Kind.Or ||
  kind === Kind.Max;

/** A function, as a table of these would be built, and kept, by an app that doesn't use it. */
const isInKind: Test = (tableau, node, concept) => {
  const { kind } = concept;
  if (kind === Kind.And) return partsHold(tableau, node, concept);
  if (kind === Kind.All) return allHold(tableau, node, concept);
  if (kind === Kind.Min) return enoughHold(tableau, node, concept);
  if (kind === Kind.Nominal) return isIndividual(tableau, node, concept);
  if (kind === Kind.Data) return isConstantIn(tableau, node, concept);
  return kind === Kind.Self ? isLooped(tableau, node, concept) : 'Unknown';
};

/** What a node's label says of whether it is in a concept. */
const labelled = ({ kb }: Tableau, { label }: Node, concept: number): Truth => {
  if (concept === TOP || label.has(concept)) return 'True';
  const complement = kb.knownComplement(concept);
  return concept === BOTTOM || (complement >= 0 && label.has(complement)) ? 'False' : 'Unknown';
};

/**
 * Whether a node of the model is in a concept.
 *
 * @internal
 */
export const holds = (tableau: Tableau, node: Node, concept: number): Truth => {
  const { kb } = tableau;
  const known = labelled(tableau, node, concept);
  if (known !== 'Unknown') return known;
  const definition = kb.get(concept);
  // The model is read off the labels: a name that is not in one does not hold there.
  if (definition.kind === Kind.Name) {
    const meaning = kb.definitions.get(concept);
    return meaning === undefined ? 'False' : holds(tableau, node, meaning);
  }
  return isNegative(definition.kind)
    ? not(holds(tableau, node, kb.not(concept)))
    : isInKind(tableau, node, definition);
};

/**
 * The labelling half of RDFC-1.0. Section names below are the
 * specification's: https://www.w3.org/TR/rdf-canon/#canonicalization
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Lexical from '../../ntriples/Lexical.ts';
import * as Term from '../../Term.ts';
import { sortCodePoints } from './codePoints.ts';

/** A term of a quad: a blank node's label, or any other term's canonical N-Quads form. */
interface Component {
  readonly position: 's' | 'o' | 'g';
  readonly blank: boolean;
  readonly text: string;
}

interface Statement {
  readonly predicate: string;
  readonly subject: Component;
  readonly object: Component;
  /** Empty for the default graph. */
  readonly graph: ReadonlyArray<Component>;
  /** The components that are blank nodes. */
  readonly blanks: ReadonlyArray<Component>;
}

/**
 * The temporary identifiers issued so far: the blank node numbered `n` is
 * `_:bn`. Immutable, so that each ordering tried can extend its own.
 */
type Issuer = HashMap.HashMap<string, number>;

interface State {
  readonly hash: (input: string) => string;
  /** The quads each blank node is in. */
  readonly mentions: ReadonlyMap<string, ReadonlyArray<Term.Quad>>;
  /** `mentions` compiled, for the nodes Hash N-Degree Quads has reached. */
  readonly statements: Map<string, ReadonlyArray<Statement>>;
  readonly firstDegree: ReadonlyMap<string, string>;
  /** The canonical issuer: labels by blank node, in the order issued. */
  readonly canonical: Map<string, string>;
  /** The results of Hash Related Blank Node, by input. The same few recur on every path. */
  readonly related: Map<string, string>;
  /** The work left before giving up. */
  work: number;
}

interface NDegree {
  readonly hash: string;
  readonly issuer: Issuer;
}

interface Path {
  readonly text: string;
  readonly issuer: Issuer;
}

/** A term that is not a blank node, as N-Quads writes it. */
const textOf = (term: Term.Term): string => {
  if (Term.isNamedNode(term)) return term.key;
  if (Term.isLiteral(term)) return Lexical.formatLiteral(term);
  // A term with no N-Quads form fails when the result is serialised.
  return Option.getOrElse(Lexical.formatTerm(term), () => '');
};

const component = (position: Component['position'], term: Term.Term): Component =>
  Term.isBlankNode(term)
    ? { position, blank: true, text: term.value }
    : { position, blank: false, text: textOf(term) };

const compile = (quad: Term.Quad): Statement => {
  const subject = component('s', quad.subject);
  const object = component('o', quad.object);
  const graph = Term.isDefaultGraph(quad.graph) ? [] : [component('g', quad.graph)];
  return {
    predicate: quad.predicate.key,
    subject,
    object,
    graph,
    blanks: [subject, object, ...graph].filter((part) => part.blank),
  };
};

const append = <A>(map: Map<string, Array<A>>, key: string, value: A): void => {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
};

/** Entries ordered by key. The keys are hashes, so code unit order is code point order. */
const sortedEntries = <A>(map: ReadonlyMap<string, A>): ReadonlyArray<readonly [string, A]> => {
  const out: Array<readonly [string, A]> = [];
  for (const key of Array.fromIterable(map.keys()).toSorted()) {
    const value = map.get(key);
    if (value !== undefined) out.push([key, value]);
  }
  return out;
};

/** Whether a quad mentions a blank node, given that none is inside a triple term. */
export const mentionsBlankNode = ({ subject, object, graph }: Term.Quad): boolean =>
  Term.isBlankNode(subject) || Term.isBlankNode(object) || Term.isBlankNode(graph);

/** The blank nodes of an issuer in the order it issued their identifiers. */
const inOrder = (issuer: Issuer): ReadonlyArray<string> =>
  Array.sort(
    issuer,
    Order.mapInput(Order.Number, (entry: readonly [string, number]) => entry[1]),
  ).map(([node]) => node);

const issue = (issuer: Issuer, node: string): Issuer =>
  HashMap.has(issuer, node) ? issuer : HashMap.set(issuer, node, HashMap.size(issuer));

/** The identifier issued to `node`, if one has been: the canonical one first. */
const identifier = (state: State, issuer: Issuer, node: string): Option.Option<string> =>
  Option.orElse(Option.fromUndefinedOr(state.canonical.get(node)), () =>
    Option.map(HashMap.get(issuer, node), (index) => `b${index}`),
  );

const issueCanonical = (state: State, node: string): void => {
  if (!state.canonical.has(node)) state.canonical.set(node, `c14n${state.canonical.size}`);
};

/** Hash First Degree Quads. */
const hashFirstDegree = (
  hash: State['hash'],
  node: string,
  quads: ReadonlyArray<Term.Quad>,
): string => {
  const write = (term: Term.Term): string =>
    Term.isBlankNode(term) ? (term.value === node ? '_:a' : '_:z') : textOf(term);
  const lines = quads.map(({ subject, predicate, object, graph }) => {
    const triple = `${write(subject)} ${predicate.key} ${write(object)}`;
    return Term.isDefaultGraph(graph) ? `${triple} .\n` : `${triple} ${write(graph)} .\n`;
  });
  return hash(sortCodePoints(lines).join(''));
};

const statementsOf = (state: State, node: string): ReadonlyArray<Statement> => {
  const known = state.statements.get(node);
  if (known !== undefined) return known;
  const statements = (state.mentions.get(node) ?? []).map(compile);
  state.statements.set(node, statements);
  return statements;
};

/** Hash Related Blank Node. */
const hashRelated = (
  state: State,
  related: Component,
  statement: Statement,
  issuer: Issuer,
): string => {
  const predicate = related.position === 'g' ? '' : statement.predicate;
  const id = Option.match(identifier(state, issuer, related.text), {
    onNone: () => state.firstDegree.get(related.text) ?? '',
    onSome: (label) => `_:${label}`,
  });
  const input = `${related.position}${predicate}${id}`;
  const known = state.related.get(input);
  if (known !== undefined) return known;
  const hash = state.hash(input);
  state.related.set(input, hash);
  return hash;
};

const spend = (state: State, amount: number): Effect.Effect<void, 'WorkLimit'> =>
  Effect.suspend(() => {
    state.work -= amount;
    return state.work < 0 ? Effect.fail('WorkLimit' as const) : Effect.void;
  });

/**
 * Rearranges `nodes` into the next ordering, or returns `false` after the
 * last. From sorted `nodes` it visits each distinct ordering once, so a node
 * listed many times (the same triple in many graphs) adds no repeats.
 */
const nextOrdering = (nodes: Array<string>): boolean => {
  const at = (index: number): string => nodes[index] ?? '';
  let pivot = nodes.length - 2;
  while (pivot >= 0 && at(pivot) >= at(pivot + 1)) pivot--;
  if (pivot < 0) return false;
  let successor = nodes.length - 1;
  while (at(successor) <= at(pivot)) successor--;
  const held = at(pivot);
  nodes[pivot] = at(successor);
  nodes[successor] = held;
  nodes.push(...nodes.splice(pivot + 1).toReversed());
  return true;
};

/** Whether a partial path can no longer beat the best so far. */
const isWorse = (text: string, best: Option.Option<Path>): boolean =>
  Option.exists(best, (path) => text.length >= path.text.length && text > path.text);

/** Whether a finished path replaces the best so far (which it does if there is none). */
const isLess = (path: Option.Option<Path>, best: Option.Option<Path>): boolean =>
  Option.exists(path, ({ text }) => !Option.exists(best, (current) => current.text <= text));

/** Hash N-Degree Quads, step 5.4: the path of one ordering, unless it is worse than `best`. */
const followOrdering = (
  state: State,
  ordering: ReadonlyArray<string>,
  start: Issuer,
  best: Option.Option<Path>,
): Effect.Effect<Option.Option<Path>, 'WorkLimit'> =>
  Effect.gen(function* () {
    let issuer = start;
    let text = '';
    const unvisited: Array<string> = [];
    for (const node of ordering) {
      if (Option.isNone(identifier(state, issuer, node))) {
        unvisited.push(node);
        issuer = issue(issuer, node);
      }
      text += `_:${Option.getOrElse(identifier(state, issuer, node), () => '')}`;
    }
    if (isWorse(text, best)) return Option.none();
    for (const node of unvisited) {
      const result = yield* hashNDegree(state, node, issuer);
      text += `_:${Option.getOrElse(identifier(state, issuer, node), () => '')}<${result.hash}>`;
      issuer = result.issuer;
      if (isWorse(text, best)) return Option.none();
    }

    return Option.some({ text, issuer });
  });

/** Hash N-Degree Quads, step 5.4: the least path over every ordering of `nodes`. */
const leastPath = (
  state: State,
  nodes: ReadonlyArray<string>,
  issuer: Issuer,
): Effect.Effect<Path, 'WorkLimit'> =>
  Effect.gen(function* () {
    const ordering = Array.sort(nodes, Order.String);
    let best = Option.none<Path>();
    do {
      yield* spend(state, ordering.length);
      const path = yield* followOrdering(state, ordering, issuer, best);
      if (isLess(path, best)) best = path;
    } while (nextOrdering(ordering));

    return Option.getOrElse(best, () => ({ text: '', issuer }));
  });

/** Hash N-Degree Quads, step 3: the other blank nodes in `node`'s quads, by related hash. */
const relatedNodes = (
  state: State,
  node: string,
  statements: ReadonlyArray<Statement>,
  issuer: Issuer,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const related = new Map<string, Array<string>>();
  for (const statement of statements) {
    for (const part of statement.blanks) {
      if (part.text !== node) {
        append(related, hashRelated(state, part, statement, issuer), part.text);
      }
    }
  }
  return related;
};

/**
 * Hash N-Degree Quads. An `Effect` so that a long chain of blank nodes can't
 * overflow the stack, and so that a caller's timeout can interrupt it.
 */
const hashNDegree = (
  state: State,
  node: string,
  start: Issuer,
): Effect.Effect<NDegree, 'WorkLimit'> =>
  Effect.gen(function* () {
    const statements = statementsOf(state, node);
    yield* spend(state, statements.length);
    let issuer = start;
    let data = '';
    for (const [hash, nodes] of sortedEntries(relatedNodes(state, node, statements, start))) {
      const path = yield* leastPath(state, nodes, issuer);
      data += `${hash}${path.text}`;
      issuer = path.issuer;
    }

    return { hash: state.hash(data), issuer };
  });

/** The quads that mention each blank node, by its label. */
const mentionsOf = (quads: ReadonlyArray<Term.Quad>): Map<string, Array<Term.Quad>> => {
  const mentions = new Map<string, Array<Term.Quad>>();
  for (const quad of quads) {
    // Once for each node, however often the quad mentions it
    const { subject, object, graph } = quad;
    if (Term.isBlankNode(subject)) append(mentions, subject.value, quad);
    if (Term.isBlankNode(object) && object.key !== subject.key) {
      append(mentions, object.value, quad);
    }
    if (Term.isBlankNode(graph) && graph.key !== subject.key && graph.key !== object.key) {
      append(mentions, graph.value, quad);
    }
  }
  return mentions;
};

/**
 * The canonical label of every blank node of `quads`, by its input label.
 * Fails once `maxWork` units of work are spent.
 *
 * @internal
 */
export const label = (
  quads: ReadonlyArray<Term.Quad>,
  hash: (input: string) => string,
  maxWork: number,
): Effect.Effect<ReadonlyMap<string, string>, 'WorkLimit'> =>
  Effect.gen(function* () {
    const mentions = mentionsOf(quads);
    const firstDegree = new Map<string, string>();
    const byHash = new Map<string, Array<string>>();
    for (const [node, mentioning] of mentions) {
      const nodeHash = hashFirstDegree(hash, node, mentioning);
      firstDegree.set(node, nodeHash);
      append(byHash, nodeHash, node);
    }
    const state: State = {
      hash,
      mentions,
      statements: new Map(),
      firstDegree,
      canonical: new Map(),
      related: new Map(),
      work: maxWork,
    };
    const classes = sortedEntries(byHash).map(([, nodes]) => nodes);
    for (const nodes of classes) {
      if (nodes.length === 1) nodes.forEach((node) => issueCanonical(state, node));
    }
    for (const nodes of classes) {
      const results = yield* Effect.forEach(
        nodes.filter((node) => !state.canonical.has(node)),
        (node) => hashNDegree(state, node, issue(HashMap.empty(), node)),
        { concurrency: 1 },
      );
      for (const result of Array.sort(
        results,
        Order.mapInput(Order.String, (entry: NDegree) => entry.hash),
      )) {
        inOrder(result.issuer).forEach((node) => issueCanonical(state, node));
      }
    }

    return state.canonical;
  });

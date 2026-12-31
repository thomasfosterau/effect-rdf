/**
 * A tableau for SROIQ with datatypes: it tries to build a model of an ontology
 * by completing a graph of individuals, and finds the ontology inconsistent
 * when every way of doing so contradicts itself.
 *
 * It follows Horrocks, Kutz and Sattler, "The Even More Irresistible SROIQ"
 * (KR 2006), with pairwise blocking anywhere in the graph as in Motik, Shearer
 * and Horrocks, "Hypertableau Reasoning for Description Logics" (JAIR 2009).
 * Every fact carries the choices it rests on, so that a contradiction undoes
 * only back to a choice that matters.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import { BOTTOM, Kind, type Key, type Knowledge, TOP } from './knowledge.ts';
import * as Ranges from './ranges.ts';

/** The choices a fact rests on, ascending. */
type Deps = ReadonlyArray<number>;

const NO_DEPS: Deps = [];

const union = (left: Deps, right: Deps): Deps => {
  if (Array.isReadonlyArrayEmpty(left) || left === right) return right;
  if (Array.isReadonlyArrayEmpty(right)) return left;
  const out: Array<number> = [];
  let at = 0;
  let other = 0;
  while (at < left.length || other < right.length) {
    const first = left[at] ?? Infinity;
    const second = right[other] ?? Infinity;
    out.push(Math.min(first, second));
    if (first <= second) at++;
    if (second <= first) other++;
  }
  // Keep the shared array where nothing was added, so that later unions are quick.
  return out.length === left.length ? left : out.length === right.length ? right : out;
};

const unionAll = (all: ReadonlyArray<Deps>): Deps => all.reduce(union, NO_DEPS);

const ALIVE = 0;
const MERGED = 1;
const PRUNED = 2;

/** An element of the model under construction: an individual, or a data value. */
export interface Node {
  readonly id: number;
  readonly isData: boolean;
  /** The node it was made as a successor of; -1 for a root, which is never blocked. */
  readonly parent: number;
  /** The individual a root was made for, or -1. */
  readonly individual: number;
  /** The concepts it is in. */
  readonly label: Map<number, Deps>;
  /** The roles that relate it to each neighbour. */
  readonly edges: Map<number, Map<number, Deps>>;
  /** The `All` concepts in its label. */
  readonly alls: Array<number>;
  /** The `Max` concepts in its label. */
  readonly maxes: Array<number>;
  /** Sets of nodes known to be distinct from each other that it is in. */
  readonly groups: Map<number, Deps>;
  state: number;
  /** The node it was merged into. */
  target: number;
  targetDeps: Deps;
  /** The label as text, for blocking; empty when out of date. */
  signature: string;
}

/** The lengths of the lists that only grow, to cut them back to. */
interface Mark {
  readonly trail: number;
  readonly nodes: number;
  readonly unions: number;
  readonly unionsDone: number;
  readonly counts: number;
  readonly countsDone: number;
  readonly needs: number;
  readonly needsDone: number;
  readonly deferred: number;
  readonly everywhere: number;
  readonly groups: number;
}

type Alternative = (deps: Deps) => void;

/** A choice that was made, and what else could be chosen. */
interface Choice {
  readonly mark: Mark;
  readonly alternatives: ReadonlyArray<Alternative>;
  next: number;
  /** What the choice itself, and the failure of each alternative so far, rest on. */
  deps: Deps;
}

/** A concept of a node that has yet to be dealt with. */
type Item = readonly [node: number, concept: number];

/**
 * How a run ended: with a model, with none possible, or without an answer yet.
 *
 * @internal
 */
export type Outcome = 'Satisfiable' | 'Unsatisfiable' | 'Unfinished';

const isRoot = ({ parent }: Node): boolean => parent < 0;

/** Numbers in order, as text. */
const ascending = (numbers: Iterable<number>): string =>
  Array.sort(numbers, Order.Number).join(' ');

/** A value node of each of two nodes, and why they have them. */
interface ValuePair {
  readonly pair: readonly [number, number];
  readonly deps: Deps;
}

/** Nodes known by their number exist until a backtrack removes them, so this is a bug if reached. */
const missing = (): never => {
  throw new RangeError('No such node');
};

/**
 * @internal
 */
export class Tableau {
  readonly kb: Knowledge;
  readonly nodes: Array<Node> = [];
  /** The root of each individual, by its number. */
  readonly roots = new Map<number, number>();

  readonly #trail: Array<() => void> = [];
  readonly #agenda: Array<Item> = [];
  readonly #dirtyData = new Set<number>();
  readonly #unions: Array<Item> = [];
  #unionsDone = 0;
  readonly #counts: Array<number> = [];
  #countsDone = 0;
  readonly #needs: Array<Item> = [];
  #needsDone = 0;
  readonly #deferred: Array<Item> = [];
  readonly #everywhere: Array<readonly [concept: number, deps: Deps]> = [];
  /** The nodes in each group of distinct ones. */
  readonly #groups: Array<Array<number>> = [];
  readonly #choices: Array<Choice> = [];

  /** What the contradiction found rests on; `None` while there is none. */
  #clash = Option.none<Deps>();
  /** Set once the ontology's own certain facts are in place: only what follows can be undone. */
  #recording = false;

  #blocked: ReadonlyArray<boolean> = [];
  /** The deps of the node last resolved: why the one asked for is the same. */
  #why: Deps = NO_DEPS;

  /** What is being asked, and how many choices had been made when it was last stated. */
  #question: ReadonlyArray<() => void> = [];
  #askedAt = 0;

  /** Steps taken since the last question. */
  steps = 0;
  /** The search for data values can't be paused, so it is given up at this step. */
  #lastStep = Infinity;
  #isStuck = false;

  constructor(kb: Knowledge) {
    this.kb = kb;
    kb.individuals.forEach((_, individual) => this.root(individual));
    kb.different.forEach((members) => this.#distinctGroup(members));
    kb.assertions.forEach(([individual, concept]) =>
      this.add(this.root(individual), concept, NO_DEPS),
    );
    kb.links.forEach(([subject, role, object]) =>
      this.connect(this.root(subject), role, this.root(object), NO_DEPS),
    );
    kb.same.forEach(([left, right]) => this.merge(this.root(left), this.root(right), NO_DEPS));
    // A model has something in it, even if the ontology names nothing.
    if (Array.isReadonlyArrayEmpty(this.nodes)) this.#newNode(-1, false, -1);
  }

  // ---------------------------------------------------------------------------
  // Nodes
  // ---------------------------------------------------------------------------

  #undoable(undo: () => void): void {
    if (this.#recording) this.#trail.push(undo);
  }

  #at(id: number): Node {
    return this.nodes[id] ?? missing();
  }

  /** The node that `id` is now, having followed the merges, with why in `#why`. */
  resolve(id: number): Node {
    let node = this.#at(id);
    this.#why = NO_DEPS;
    while (node.state === MERGED) {
      this.#why = union(this.#why, node.targetDeps);
      node = this.#at(node.target);
    }
    return node;
  }

  #newNode(parent: number, isData: boolean, individual: number): number {
    const id = this.nodes.length;
    this.nodes.push({
      id,
      isData,
      parent,
      individual,
      label: new Map(),
      edges: new Map(),
      alls: [],
      maxes: [],
      groups: new Map(),
      state: ALIVE,
      target: -1,
      targetDeps: NO_DEPS,
      signature: '',
    });
    if (!isData) {
      this.kb.globals.forEach((concept) => this.add(id, concept, NO_DEPS));
      this.#everywhere.forEach(([concept, deps]) => this.add(id, concept, deps));
    }
    return id;
  }

  /** The node of an individual, made if it is new. */
  root(individual: number): number {
    const known = this.roots.get(individual);
    if (known !== undefined) return known;
    const id = this.#newNode(-1, false, individual);
    this.roots.set(individual, id);
    this.#undoable(() => this.roots.delete(individual));
    this.add(id, this.kb.nominal(individual), NO_DEPS);
    return id;
  }

  /** A new data value, which `NotNominal` can refer to by `individual`. */
  value(individual: number): number {
    const id = this.#newNode(-1, true, individual);
    this.roots.set(individual, id);
    this.#undoable(() => this.roots.delete(individual));
    return id;
  }

  /** A new element that is no known individual. */
  something(): number {
    return this.#newNode(-1, false, -1);
  }

  #fail(deps: Deps): void {
    if (Option.isNone(this.#clash)) this.#clash = Option.some(deps);
  }

  add(id: number, concept: number, deps: Deps): void {
    if (concept === TOP) return;
    const node = this.resolve(id);
    if (node.state === PRUNED) return;
    const why = union(deps, this.#why);
    if (concept === BOTTOM) {
      this.#fail(why);
      return;
    }
    const { label } = node;
    if (label.has(concept)) return;
    label.set(concept, why);
    node.signature = '';
    this.#undoable(() => {
      label.delete(concept);
      node.signature = '';
    });
    const complement = this.kb.knownComplement(concept);
    const against = complement < 0 ? undefined : label.get(complement);
    if (against !== undefined) this.#fail(union(why, against));
    else this.#agenda.push([node.id, concept]);
  }

  /** Relates two nodes by a role, and so by every role it implies. */
  connect(from: number, role: number, to: number, deps: Deps): void {
    const subject = this.resolve(from);
    const subjectWhy = this.#why;
    const object = this.resolve(to);
    if (subject.state === PRUNED || object.state === PRUNED) return;
    const why = unionAll([deps, subjectWhy, this.#why]);
    this.kb.roles.supers(role).forEach((sup) => {
      const inverse = this.kb.roles.inverse(sup);
      const isNew = this.#relate(subject, sup, object, why);
      if (this.#relate(object, inverse, subject, why) || isNew) {
        this.#propagate(subject, sup, object, why);
        this.#propagate(object, inverse, subject, why);
      }
    });
    if (Array.isReadonlyArrayNonEmpty(subject.maxes)) this.#counts.push(subject.id);
    if (Array.isReadonlyArrayNonEmpty(object.maxes)) this.#counts.push(object.id);
  }

  #relate(subject: Node, role: number, object: Node, deps: Deps): boolean {
    let roles = subject.edges.get(object.id);
    if (roles === undefined) {
      roles = new Map();
      subject.edges.set(object.id, roles);
      this.#undoable(() => subject.edges.delete(object.id));
    }
    if (roles.has(role)) return false;
    const known = roles;
    known.set(role, deps);
    this.#undoable(() => known.delete(role));
    if (subject.id === object.id) {
      // `NotSelf` is made with `Self`, so nothing forbids a loop unless both exist.
      const forbidden = [...subject.label].find(([concept]) => {
        const { kind, role: other } = this.kb.get(concept);
        return kind === Kind.NotSelf && other === role;
      });
      if (forbidden !== undefined) this.#fail(union(deps, forbidden[1]));
    }
    this.kb.disjoint.get(role)?.forEach((other) => this.#keepApart(subject, role, object, other));
    return true;
  }

  /** `subject` has `object` by `role`, which is disjoint with `other`. */
  #keepApart(subject: Node, role: number, object: Node, other: number): void {
    const own = subject.edges.get(object.id);
    const deps = own?.get(role) ?? NO_DEPS;
    const clash = own?.get(other);
    if (clash !== undefined) this.#fail(union(deps, clash));
    // Two values are the same value whichever nodes they are, so they are kept apart.
    if (object.isData)
      this.#successors(subject, other).forEach(([id, why]) =>
        this.distinct(object.id, id, union(deps, why)),
      );
  }

  /** The neighbours of a node by a role, with why. */
  #successors(node: Node, role: number): Array<readonly [id: number, deps: Deps]> {
    const found: Array<readonly [number, Deps]> = [];
    node.edges.forEach((roles, id) => {
      const deps = roles.get(role);
      if (deps !== undefined && this.#at(id).state === ALIVE) found.push([id, deps]);
    });
    return found;
  }

  /** Carries the universals of `subject` over a new edge. */
  #propagate(subject: Node, role: number, object: Node, deps: Deps): void {
    for (const concept of subject.alls) this.#follow(subject, concept, role, object, deps);
  }

  #follow(subject: Node, concept: number, role: number, object: Node, deps: Deps): void {
    const { value, role: automaton, filler } = this.kb.get(concept);
    const moves = this.kb.automata[automaton]?.moves[value] ?? [];
    for (const move of moves)
      if (move.role === role)
        this.add(
          object.id,
          this.kb.allFrom(automaton, move.to, filler),
          union(deps, subject.label.get(concept) ?? NO_DEPS),
        );
  }

  // ---------------------------------------------------------------------------
  // Equality
  // ---------------------------------------------------------------------------

  /** Why two nodes can't be the same, if that is known. */
  #apart(left: Node, right: Node): Option.Option<Deps> {
    const [few, many] =
      left.groups.size <= right.groups.size
        ? [left.groups, right.groups]
        : [right.groups, left.groups];
    for (const [group, deps] of few) {
      const other = many.get(group);
      if (other !== undefined) return Option.some(union(deps, other));
    }
    if (!left.isData) return Option.none();
    return Option.flatMap(this.#constant(left), (value) =>
      Option.flatMap(this.#constant(right), (other) =>
        value.value.key === other.value.key
          ? Option.none()
          : Option.some(union(value.deps, other.deps)),
      ),
    );
  }

  #join(node: Node, group: number, deps: Deps): void {
    const known = node.groups.get(group);
    if (known !== undefined) {
      this.#fail(union(deps, known));
      return;
    }
    node.groups.set(group, deps);
    const members = this.#groups[group];
    members?.push(node.id);
    this.#undoable(() => {
      node.groups.delete(group);
      members?.pop();
    });
    if (node.isData) this.#dirtyData.add(node.id);
    this.#recount(node);
  }

  distinct(left: number, right: number, deps: Deps): void {
    const first = this.resolve(left);
    const why = this.#why;
    const second = this.resolve(right);
    if (first.state === PRUNED || second.state === PRUNED) return;
    const reasons = unionAll([deps, why, this.#why]);
    if (first.id === second.id) {
      this.#fail(reasons);
      return;
    }
    if (Option.isSome(this.#apart(first, second))) return;
    const group = this.#groups.length;
    this.#groups.push([]);
    this.#join(first, group, reasons);
    this.#join(second, group, reasons);
  }

  #distinctGroup(individuals: ReadonlyArray<number>): void {
    const group = this.#groups.length;
    this.#groups.push([]);
    individuals.forEach((individual) => {
      const node = this.resolve(this.root(individual));
      this.#join(node, group, this.#why);
    });
  }

  /** Makes two nodes one, choosing which to keep: a root, or else the older. */
  merge(left: number, right: number, deps: Deps): void {
    const first = this.resolve(left);
    const why = this.#why;
    const second = this.resolve(right);
    if (first.id === second.id || first.state === PRUNED || second.state === PRUNED) return;
    const reasons = unionAll([deps, why, this.#why]);
    const apart = this.#apart(first, second);
    if (Option.isSome(apart)) {
      this.#fail(union(reasons, apart.value));
      return;
    }
    const keepFirst = isRoot(first) === isRoot(second) ? first.id < second.id : isRoot(first);
    if (keepFirst) this.#mergeInto(second, first, reasons);
    else this.#mergeInto(first, second, reasons);
  }

  #retire(node: Node, state: number, target: number, deps: Deps): void {
    node.state = state;
    node.target = target;
    node.targetDeps = deps;
    this.#undoable(() => {
      node.state = ALIVE;
      node.target = -1;
      node.targetDeps = NO_DEPS;
    });
  }

  #mergeInto(from: Node, to: Node, deps: Deps): void {
    this.#retire(from, MERGED, to.id, deps);
    from.edges.forEach((roles, id) => {
      const other = this.#at(id);
      if (id === from.id)
        roles.forEach((why, role) => this.connect(to.id, role, to.id, union(why, deps)));
      else if (other.state !== ALIVE) return;
      // What was only made to satisfy the old node goes; the new one makes its own.
      else if (other.parent === from.id) this.#prune(other);
      else roles.forEach((why, role) => this.connect(to.id, role, id, union(why, deps)));
    });
    from.groups.forEach((why, group) => this.#join(to, group, union(why, deps)));
    from.label.forEach((why, concept) => this.add(to.id, concept, union(why, deps)));
  }

  #prune(node: Node): void {
    const stack = [node];
    for (;;) {
      const next = stack.pop();
      if (next === undefined) break;
      this.#retire(next, PRUNED, -1, NO_DEPS);
      next.edges.forEach((_, id) => {
        const other = this.#at(id);
        if (other.parent === next.id && other.state === ALIVE) stack.push(other);
      });
    }
  }

  // ---------------------------------------------------------------------------
  // What each concept demands
  // ---------------------------------------------------------------------------

  #process([id, concept]: Item): void {
    const node = this.#at(id);
    if (node.state !== ALIVE) return;
    const deps = node.label.get(concept);
    if (deps === undefined) return;
    this.#fire(node, concept);
    if (this.kb.counted.has(concept)) this.#recount(node);
    this.#demands.get(this.kb.get(concept).kind)?.(node, concept, deps);
  }

  /** Has the neighbours that limit how many of a kind they have count again. */
  #recount({ edges }: Node): void {
    edges.forEach((_, id) => {
      if (Array.isReadonlyArrayNonEmpty(this.#at(id).maxes)) this.#counts.push(id);
    });
  }

  /** What each kind of concept demands of a node whose label it joins. */
  readonly #demands: ReadonlyMap<number, (node: Node, concept: number, deps: Deps) => void> =
    new Map<number, (node: Node, concept: number, deps: Deps) => void>([
      [
        Kind.And,
        ({ id }, concept, deps) =>
          this.kb.get(concept).parts.forEach((part) => this.add(id, part, deps)),
      ],
      [Kind.Or, ({ id }, concept) => this.#unions.push([id, concept])],
      [Kind.All, (node, concept, deps) => this.#newAll(node, concept, deps)],
      [Kind.Min, ({ id }, concept) => this.#needs.push([id, concept])],
      [Kind.Somewhere, ({ id }, concept) => this.#needs.push([id, concept])],
      [Kind.Max, (node, concept) => this.#newMax(node, concept)],
      [
        Kind.Nominal,
        ({ id }, concept, deps) => this.merge(id, this.root(this.kb.get(concept).value), deps),
      ],
      [
        Kind.NotNominal,
        ({ id }, concept, deps) => this.distinct(id, this.root(this.kb.get(concept).value), deps),
      ],
      [Kind.Data, (node) => this.#newData(node)],
      [Kind.NotData, (node) => this.#newData(node)],
      [Kind.Self, ({ id }, concept, deps) => this.connect(id, this.kb.get(concept).role, id, deps)],
      [Kind.NotSelf, (node, concept, deps) => this.#noLoop(node, concept, deps)],
      [Kind.Everywhere, (_, concept, deps) => this.#newEverywhere(concept, deps)],
    ]);

  #newMax(node: Node, concept: number): void {
    node.maxes.push(concept);
    this.#undoable(() => node.maxes.pop());
    this.#counts.push(node.id);
  }

  #noLoop({ id, edges }: Node, concept: number, deps: Deps): void {
    const loop = edges.get(id)?.get(this.kb.get(concept).role);
    if (loop !== undefined) this.#fail(union(deps, loop));
  }

  #newEverywhere(concept: number, deps: Deps): void {
    const { filler } = this.kb.get(concept);
    this.#everywhere.push([filler, deps]);
    this.nodes.forEach((other) => {
      if (!other.isData && other.state === ALIVE) this.add(other.id, filler, deps);
    });
  }

  #newAll(node: Node, concept: number, deps: Deps): void {
    node.alls.push(concept);
    this.#undoable(() => node.alls.pop());
    [...node.edges].forEach(([other, roles]) => {
      const object = this.#at(other);
      if (object.state === ALIVE)
        roles.forEach((why, role) => this.#follow(node, concept, role, object, union(why, deps)));
    });
  }

  #newData(node: Node): void {
    this.#dirtyData.add(node.id);
    // A value that has become known may differ from others that are counted.
    node.edges.forEach((_, other) => {
      if (Array.isReadonlyArrayNonEmpty(this.#at(other).maxes)) this.#counts.push(other);
    });
  }

  /** Applies the rules that a new concept completes the body of. */
  #fire(node: Node, concept: number): void {
    this.kb.rulesOf.get(concept)?.forEach(({ body, head }) => {
      let why = NO_DEPS;
      for (const id of body) {
        const deps = node.label.get(id);
        if (deps === undefined) return;
        why = union(why, deps);
      }
      this.add(node.id, head, why);
    });
  }

  // ---------------------------------------------------------------------------
  // Choices
  // ---------------------------------------------------------------------------

  #mark(): Mark {
    return {
      trail: this.#trail.length,
      nodes: this.nodes.length,
      unions: this.#unions.length,
      unionsDone: this.#unionsDone,
      counts: this.#counts.length,
      countsDone: this.#countsDone,
      needs: this.#needs.length,
      needsDone: this.#needsDone,
      deferred: this.#deferred.length,
      everywhere: this.#everywhere.length,
      groups: this.#groups.length,
    };
  }

  #undo(mark: Mark): void {
    while (this.#trail.length > mark.trail) this.#trail.pop()?.();
    this.nodes.length = mark.nodes;
    this.#unions.length = mark.unions;
    this.#unionsDone = mark.unionsDone;
    this.#counts.length = mark.counts;
    this.#countsDone = mark.countsDone;
    this.#needs.length = mark.needs;
    this.#needsDone = mark.needsDone;
    this.#deferred.length = mark.deferred;
    this.#everywhere.length = mark.everywhere;
    this.#groups.length = mark.groups;
    this.#agenda.length = 0;
    this.#dirtyData.clear();
    this.#blocked = [];
    this.#clash = Option.none();
  }

  /** Takes the first alternative, leaving the others for when it fails. */
  #choose(alternatives: ReadonlyArray<Alternative>, deps: Deps): void {
    const [first] = alternatives;
    if (first === undefined) this.#fail(deps);
    else if (alternatives.length === 1) first(deps);
    else {
      this.#choices.push({ mark: this.#mark(), alternatives, next: 1, deps });
      first(union(deps, [this.#choices.length]));
    }
  }

  /** Undoes the last choice the contradiction rests on. False if it rests on none. */
  #backtrack(clash: Deps): boolean {
    let deps = clash;
    for (;;) {
      const level = deps[deps.length - 1];
      if (level === undefined) return false;
      const choice = this.#choices[level - 1] ?? missing();
      this.#choices.length = level;
      choice.deps = union(choice.deps, deps.slice(0, -1));
      const alternative = choice.alternatives[choice.next];
      this.#undo(choice.mark);
      if (level <= this.#askedAt) {
        this.#askedAt = level - 1;
        this.#question.forEach((state) => state());
      }
      if (alternative !== undefined) {
        choice.next++;
        const isLast = choice.next === choice.alternatives.length;
        if (isLast) this.#choices.length = level - 1;
        alternative(isLast ? choice.deps : union(choice.deps, [level]));
        return true;
      }
      deps = choice.deps;
      this.#choices.length = level - 1;
    }
  }

  #expandUnion([id, concept]: Item): void {
    const node = this.#at(id);
    const own = node.label.get(concept);
    if (node.state !== ALIVE || own === undefined) return;
    let deps = own;
    const open: Array<number> = [];
    for (const part of this.kb.get(concept).parts) {
      const known = this.#decided(node, part);
      if (Option.isNone(known)) open.push(part);
      else if (known.value.holds) return;
      else deps = union(deps, known.value.deps);
    }
    // What makes no new nodes goes first.
    const kindOf = (part: number): number => this.kb.get(part).kind;
    const ordered = Array.appendAll(
      open.filter((part) => kindOf(part) !== Kind.Min),
      open.filter((part) => kindOf(part) === Kind.Min),
    );
    this.#choose(
      ordered.map((part, index) => (why: Deps) => {
        // The earlier ones failed, so they can be ruled out; for a name that costs nothing.
        ordered.slice(0, index).forEach((other) => {
          if (kindOf(other) <= Kind.NotData) this.add(id, this.kb.not(other), why);
        });
        this.add(id, part, why);
      }),
      deps,
    );
  }

  /** Whether a node is already in a concept or its complement. */
  #decided(
    node: Node,
    concept: number,
  ): Option.Option<{ readonly holds: boolean; readonly deps: Deps }> {
    if (concept === TOP) return Option.some({ holds: true, deps: NO_DEPS });
    const deps = node.label.get(concept);
    if (deps !== undefined) return Option.some({ holds: true, deps });
    const against = node.label.get(this.kb.not(concept));
    if (against !== undefined) return Option.some({ holds: false, deps: against });
    const { kind, value } = this.kb.get(concept);
    if (kind !== Kind.Data && kind !== Kind.NotData) return Option.none();
    return Option.map(this.#constant(node), (constant) => {
      const atom = this.kb.atoms[value] ?? missing();
      return {
        holds: Ranges.contains(atom, constant.value) === (kind === Kind.Data),
        deps: constant.deps,
      };
    });
  }

  /** Whether the filler of a restriction holds of a node, for certain. */
  #isIn(node: Node, filler: number): Option.Option<Deps> {
    const known = this.#decided(node, filler);
    return Option.isSome(known) && known.value.holds
      ? Option.some(known.value.deps)
      : Option.none();
  }

  // ---------------------------------------------------------------------------
  // Counting
  // ---------------------------------------------------------------------------

  #checkCounts(id: number): void {
    const node = this.#at(id);
    if (node.state !== ALIVE) return;
    for (const concept of node.maxes) {
      const { value, role, filler } = this.kb.get(concept);
      const members: Array<readonly [node: Node, deps: Deps]> = [];
      for (const [other, deps] of this.#successors(node, role)) {
        const successor = this.#at(other);
        const known = this.#decided(successor, filler);
        if (Option.isNone(known)) {
          // Whether it counts has to be settled, and then this node looked at again.
          this.#counts.push(id);
          this.#choose(
            [
              (why) => this.add(other, this.kb.not(filler), why),
              (why) => this.add(other, filler, why),
            ],
            NO_DEPS,
          );
          return;
        }
        if (known.value.holds) members.push([successor, union(deps, known.value.deps)]);
      }
      const own = node.label.get(concept) ?? NO_DEPS;
      if (this.#nameNeighbours(node, concept, members, own)) return;
      if (members.length > value) {
        this.#counts.push(id);
        this.#mergeSome(members, value, own);
        return;
      }
    }
  }

  /** Of more than `count` nodes, two must be the same. */
  #mergeSome(
    members: ReadonlyArray<readonly [node: Node, deps: Deps]>,
    count: number,
    deps: Deps,
  ): void {
    // Any `count + 1` will do; those known to be distinct leave the fewest pairs to try.
    const chosen = this.#distinctOf(members);
    const picked = [...chosen, ...members.filter((member) => !chosen.includes(member))].slice(
      0,
      count + 1,
    );
    let why = unionAll([deps, ...picked.map(([, own]) => own)]);
    const alternatives: Array<Alternative> = [];
    picked.forEach(([left], index) =>
      picked.slice(index + 1).forEach(([right]) => {
        const apart = this.#apart(left, right);
        if (Option.isSome(apart)) why = union(why, apart.value);
        else alternatives.push((reasons) => this.merge(left.id, right.id, reasons));
      }),
    );
    this.#choose(count === 1 ? alternatives.slice(0, 1) : alternatives, why);
  }

  /** Some of the nodes that are all known to be distinct. */
  #distinctOf(
    members: ReadonlyArray<readonly [node: Node, deps: Deps]>,
  ): ReadonlyArray<readonly [node: Node, deps: Deps]> {
    const chosen: Array<readonly [Node, Deps]> = [];
    members.forEach((member) => {
      if (chosen.every(([other]) => Option.isSome(this.#apart(other, member[0]))))
        chosen.push(member);
    });
    return chosen;
  }

  /**
   * A root that is limited in what is related to it must not have that come
   * from inside a tree, which may be repeated for ever. So the neighbours it
   * can have are made roots of their own (the NN-rule).
   */
  #nameNeighbours(
    node: Node,
    concept: number,
    members: ReadonlyArray<readonly [node: Node, deps: Deps]>,
    deps: Deps,
  ): boolean {
    if (node.parent >= 0) return false;
    const inner = members.find(
      ([other]) => !other.isData && other.parent >= 0 && other.parent !== node.id,
    );
    if (inner === undefined) return false;
    const { value, role, filler } = this.kb.get(concept);
    const named = this.#distinctOf(members.filter(([other]) => other.parent < 0)).length;
    const counts = Array.range(1, value);
    if (counts.some((count) => count <= named && node.label.has(this.kb.max(count, role, filler))))
      return false;
    this.#counts.push(node.id);
    this.#choose(
      counts.map((count) => (why: Deps) => {
        this.add(node.id, this.kb.max(count, role, filler), why);
        this.#createSuccessors(node, role, filler, count, why, -1);
      }),
      union(deps, inner[1]),
    );
    return true;
  }

  // ---------------------------------------------------------------------------
  // New nodes
  // ---------------------------------------------------------------------------

  #createSuccessors(
    node: Node,
    role: number,
    filler: number,
    count: number,
    deps: Deps,
    parent: number,
  ): void {
    const isData = this.kb.isDataRole[role] === true;
    const group = this.#groups.length;
    if (count > 1) this.#groups.push([]);
    for (let index = 0; index < count; index++) {
      const id = this.#newNode(parent, isData, -1);
      this.add(id, filler, deps);
      this.connect(node.id, role, id, deps);
      if (count > 1) this.#join(this.#at(id), group, deps);
    }
  }

  #isSatisfied(node: Node, concept: number): boolean {
    const { kind, value, role, filler } = this.kb.get(concept);
    if (kind === Kind.Somewhere)
      return this.nodes.some(
        (other) => !other.isData && other.state === ALIVE && other.label.has(filler),
      );
    const members = this.#successors(node, role)
      .map(([id, deps]) => [this.#at(id), deps] as const)
      .filter(([other]) => Option.isSome(this.#isIn(other, filler)));
    if (value === 1 || members.length < value) return members.length >= value;
    // The nodes made for it share a group, which has to be found or they'd be made for ever.
    const sizes = new Map<number, number>();
    members.forEach(([other]) =>
      other.groups.forEach((_, group) => sizes.set(group, (sizes.get(group) ?? 0) + 1)),
    );
    return (
      [...sizes.values()].some((size) => size >= value) || this.#distinctOf(members).length >= value
    );
  }

  // ---------------------------------------------------------------------------
  // Reading a model
  // ---------------------------------------------------------------------------

  /** The nodes that would have more successors if another did not stand for them. */
  cutShort(): ReadonlySet<number> {
    return new Set(this.#deferred.map(([id]) => id));
  }

  /** The live neighbours of a node by a role, and whether that is certain. */
  neighbours(node: Node, role: number): ReadonlyArray<readonly [node: Node, isCertain: boolean]> {
    return this.#successors(node, role).map(([id, deps]) => [
      this.#at(id),
      Array.isReadonlyArrayEmpty(deps),
    ]);
  }

  /** The value a data node is said to be, and whether that is certain. */
  constant(
    node: Node,
  ): Option.Option<{ readonly value: Ranges.Value; readonly isCertain: boolean }> {
    return Option.map(this.#constant(node), ({ value, deps }) => ({
      value,
      isCertain: Array.isReadonlyArrayEmpty(deps),
    }));
  }

  /** Whether a node is, for certain, the one that `resolve` gives. */
  isCertainlyItself(id: number): boolean {
    this.resolve(id);
    return Array.isReadonlyArrayEmpty(this.#why);
  }

  // ---------------------------------------------------------------------------
  // Successors
  // ---------------------------------------------------------------------------

  /** Gives a node the successors a concept demands. */
  #satisfy(node: Node, concept: number): void {
    const deps = node.label.get(concept) ?? NO_DEPS;
    const { kind, value, role, filler } = this.kb.get(concept);
    if (kind === Kind.Somewhere) {
      this.add(this.#newNode(-1, false, -1), filler, deps);
      return;
    }
    const only = this.kb.get(filler);
    if (value === 1 && only.kind === Kind.Nominal)
      this.connect(node.id, role, this.root(only.value), deps);
    else this.#createSuccessors(node, role, filler, value, deps, node.id);
  }

  #meetNeed(item: Item): void {
    const [id, concept] = item;
    const node = this.#at(id);
    if (node.state !== ALIVE || this.#isSatisfied(node, concept)) return;
    if (node.parent >= 0) {
      if (id >= this.#blocked.length) this.#findBlocked();
      if (this.#blocked[id] === true) {
        this.#deferred.push(item);
        return;
      }
    }
    this.#satisfy(node, concept);
  }

  /** Meets the needs of nodes that are no longer blocked. False if there are none. */
  #revisitDeferred(): boolean {
    if (Array.isReadonlyArrayEmpty(this.#deferred)) return false;
    this.#findBlocked();
    const due = this.#deferred.filter(([id, concept]) => {
      const node = this.#at(id);
      return (
        node.state === ALIVE && this.#blocked[id] !== true && !this.#isSatisfied(node, concept)
      );
    });
    due.forEach((item) => this.#needs.push(item));
    return Array.isReadonlyArrayNonEmpty(due);
  }

  #signature(node: Node): string {
    if (node.signature === '') node.signature = `${ascending(node.label.keys())}.`;
    return node.signature;
  }

  #edgeSignature(from: Node, to: Node): string {
    const roles = from.edges.get(to.id);
    return roles === undefined ? '' : ascending(roles.keys());
  }

  /**
   * Finds the nodes that need no successors: each looks just like an earlier
   * one, down to its parent and how they are related, whose successors would do.
   */
  #findBlocked(): void {
    const blocked: Array<boolean> = [];
    const seen = new Set<string>();
    this.nodes.forEach((node) => {
      blocked.push(false);
      if (node.isData || node.parent < 0 || node.state !== ALIVE) return;
      const parent = this.#at(node.parent);
      if (blocked[parent.id] === true) {
        blocked[node.id] = true;
        return;
      }
      const above = parent.parent < 0 ? `#${parent.id}` : this.#signature(parent);
      const text = [
        this.#signature(node),
        this.#edgeSignature(node, node),
        this.#edgeSignature(parent, node),
        above,
        this.#edgeSignature(parent, parent),
      ].join('|');
      if (seen.has(text)) blocked[node.id] = true;
      else seen.add(text);
    });
    this.#blocked = blocked;
  }

  // ---------------------------------------------------------------------------
  // Data
  // ---------------------------------------------------------------------------

  #atomsOf(node: Node) {
    const positive: Array<Ranges.Atom> = [];
    const negative: Array<Ranges.Atom> = [];
    let deps = NO_DEPS;
    node.label.forEach((why, concept) => {
      const { kind, value } = this.kb.get(concept);
      if (kind !== Kind.Data && kind !== Kind.NotData) return;
      (kind === Kind.Data ? positive : negative).push(this.kb.atoms[value] ?? missing());
      deps = union(deps, why);
    });
    return { positive, negative, deps };
  }

  /** The value a data node is said to be. */
  #constant(node: Node): Option.Option<{ readonly value: Ranges.Value; readonly deps: Deps }> {
    for (const [concept, deps] of node.label) {
      const { kind, value } = this.kb.get(concept);
      if (kind !== Kind.Data) continue;
      const atom = this.kb.atoms[value] ?? missing();
      if (Predicate.isTagged(atom, 'OneOf') && atom.values.size === 1)
        for (const only of atom.values.values()) return Option.some({ value: only, deps });
    }
    return Option.none();
  }

  /** The live data nodes that a node must differ from. */
  #rivals(node: Node): ReadonlyMap<number, Deps> {
    const rivals = new Map<number, Deps>();
    node.groups.forEach((why, group) =>
      this.#groups[group]?.forEach((id) => {
        const other = this.#at(id);
        const deps = other.groups.get(group);
        if (id !== node.id && other.state === ALIVE && deps !== undefined)
          rivals.set(id, union(why, deps));
      }),
    );
    return rivals;
  }

  /** Checks that values can be found for the data nodes that changed. */
  #checkData(): void {
    const changed = [...this.#dirtyData]
      .map((id) => this.#at(id))
      .filter((node) => node.state === ALIVE);
    this.#dirtyData.clear();
    const checked = new Set<number>();
    for (const start of changed) {
      if (checked.has(start.id)) continue;
      const component = new Map([[start.id, start]]);
      component.forEach((node) =>
        this.#rivals(node).forEach((_, id) => component.set(id, this.#at(id))),
      );
      component.forEach((_, id) => checked.add(id));
      this.#assign([...component.values()]);
      if (Option.isSome(this.#clash)) return;
    }
  }

  #assign(nodes: ReadonlyArray<Node>): void {
    interface Entry {
      readonly id: number;
      readonly rivals: ReadonlyMap<number, Deps>;
      readonly values: ReadonlyArray<string>;
      readonly deps: Deps;
    }
    let entries: Array<Entry> = [];
    for (const node of nodes) {
      const rivals = this.#rivals(node);
      const { positive, negative, deps } = this.#atomsOf(node);
      const values = Ranges.members(positive, negative, rivals.size + 1);
      // With more values than rivals there is always one left.
      if (Option.isNone(values)) continue;
      if (Array.isReadonlyArrayEmpty(values.value)) {
        this.#fail(deps);
        return;
      }
      entries.push({ id: node.id, rivals, deps, values: values.value.map(({ key }) => key) });
    }
    for (;;) {
      const tight = entries.filter(
        ({ rivals, values }) =>
          values.length <= entries.filter((other) => rivals.has(other.id)).length,
      );
      if (tight.length === entries.length) break;
      entries = tight;
    }
    if (Array.isReadonlyArrayEmpty(entries)) return;
    const chosen = new Map<number, string>();
    const order = Array.sort(entries, byChoices);
    const assign = (index: number): boolean => {
      const entry = order[index];
      if (entry === undefined) return true;
      this.steps++;
      if (this.steps > this.#lastStep) {
        this.#isStuck = true;
        return true;
      }
      return entry.values.some((value) => {
        for (const id of entry.rivals.keys()) if (chosen.get(id) === value) return false;
        chosen.set(entry.id, value);
        if (assign(index + 1)) return true;
        chosen.delete(entry.id);
        return false;
      });
    };
    if (assign(0)) return;
    const ids = new Set(entries.map(({ id }) => id));
    this.#fail(
      unionAll(
        entries.flatMap(({ deps, rivals }) =>
          Array.prepend(
            [...rivals].flatMap(([id, why]) => (ids.has(id) ? [why] : [])),
            deps,
          ),
        ),
      ),
    );
  }

  // ---------------------------------------------------------------------------
  // Keys
  // ---------------------------------------------------------------------------

  /** Applies the keys to the named individuals. True if there was something to do. */
  #checkKeys(): boolean {
    return this.kb.keys.some((key) => this.#checkKey(key));
  }

  /** The nodes of the named individuals, with why each is the node it is. */
  #namedNodes(): ReadonlyMap<number, Deps> {
    const named = new Map<number, Deps>();
    this.roots.forEach((id, individual) => {
      if (this.kb.isNamed[individual] !== true) return;
      const { id: now } = this.resolve(id);
      const known = named.get(now);
      if (known === undefined || known.length > this.#why.length) named.set(now, this.#why);
    });
    return named;
  }

  #checkKey(key: Key): boolean {
    const named = this.#namedNodes();
    const roles = [...key.objects, ...key.values];
    const candidates = [...named.keys()]
      .map((id) => this.#at(id))
      .filter((node) =>
        roles.every((role) => Array.isReadonlyArrayNonEmpty(this.#successors(node, role))),
      );
    return candidates.some((left, index) =>
      candidates.slice(index + 1).some((right) => this.#checkPair(key, left, right, named)),
    );
  }

  /** Why two nodes share a named value of each object property of a key, if they do. */
  #sharedObjects(
    key: Key,
    left: Node,
    right: Node,
    named: ReadonlyMap<number, Deps>,
  ): Option.Option<Deps> {
    return Option.map(
      Option.all(
        key.objects.map((role) => {
          const others = new Map(this.#successors(right, role));
          return Option.map(
            Array.findFirst(
              this.#successors(left, role),
              ([id]) => others.has(id) && named.has(id),
            ),
            ([id, why]) => unionAll([why, others.get(id) ?? NO_DEPS, named.get(id) ?? NO_DEPS]),
          );
        }),
      ),
      unionAll,
    );
  }

  /** A value of a data property for each of two nodes, not known to differ, and why they have it. */
  #pairOfValues(left: Node, right: Node, role: number): Option.Option<ValuePair> {
    const others = this.#successors(right, role);
    return Array.findFirst(this.#successors(left, role), ([id, why]) =>
      Option.map(
        Array.findFirst(others, ([other]) =>
          Option.isNone(this.#apart(this.#at(id), this.#at(other))),
        ),
        ([other, otherWhy]) => ({ pair: [id, other] as const, deps: union(why, otherWhy) }),
      ),
    );
  }

  /** Tries both whether a node is in a concept and whether it is not. */
  #decide({ id }: Node, concept: number): void {
    this.#choose(
      [
        (reasons) => this.add(id, this.kb.not(concept), reasons),
        (reasons) => this.add(id, concept, reasons),
      ],
      NO_DEPS,
    );
  }

  #checkPair(key: Key, left: Node, right: Node, named: ReadonlyMap<number, Deps>): boolean {
    const objects = this.#sharedObjects(key, left, right, named);
    const values = Option.all(key.values.map((role) => this.#pairOfValues(left, right, role)));
    if (Option.isNone(objects) || Option.isNone(values)) return false;
    const reasons = [
      named.get(left.id) ?? NO_DEPS,
      named.get(right.id) ?? NO_DEPS,
      objects.value,
      ...values.value.map(({ deps }) => deps),
    ];
    for (const node of [left, right]) {
      const known = this.#decided(node, key.keyed);
      if (Option.isNone(known)) {
        this.#decide(node, key.keyed);
        return true;
      }
      if (!known.value.holds) return false;
      reasons.push(known.value.deps);
    }
    this.#choose(
      [
        ...values.value.map(
          ({ pair: [value, other] }) =>
            (why: Deps) =>
              this.distinct(value, other, why),
        ),
        (why) => this.merge(left.id, right.id, why),
      ],
      unionAll(reasons),
    );
    return true;
  }

  // ---------------------------------------------------------------------------
  // Running
  // ---------------------------------------------------------------------------

  /** Does the next thing there is to do. False if there is none: the graph is a model. */
  #step(): boolean {
    const item = this.#agenda.pop();
    if (item !== undefined) this.#process(item);
    else if (this.#dirtyData.size > 0) this.#checkData();
    else if (!this.#recording) {
      this.#recording = true;
      this.#certain = this.#mark();
    } else return this.#stepCostly();
    return true;
  }

  /** The things that can lead to a choice or to a new node, once all else is done. */
  #stepCostly(): boolean {
    const count = this.#counts[this.#countsDone];
    if (count !== undefined) {
      this.#countsDone++;
      this.#checkCounts(count);
      return true;
    }
    const either = this.#unions[this.#unionsDone];
    if (either !== undefined) {
      this.#unionsDone++;
      this.#expandUnion(either);
      return true;
    }
    const need = this.#needs[this.#needsDone];
    if (need === undefined) return this.#checkKeys() || this.#revisitDeferred();
    this.#needsDone++;
    this.#meetNeed(need);
    return true;
  }

  /** The state with only what the ontology makes certain. */
  #certain = this.#mark();

  /** Works for at most `limit` steps, and up to step `last` in all. */
  run(limit: number, last: number): Outcome {
    const end = Math.min(this.steps + limit, last);
    this.#lastStep = last;
    while (this.steps < end) {
      this.steps++;
      const clash = this.#clash;
      if (Option.isSome(clash)) {
        if (!this.#backtrack(clash.value)) return 'Unsatisfiable';
      } else if (this.#isStuck) break;
      else if (!this.#step()) return 'Satisfiable';
    }
    return 'Unfinished';
  }

  /** Goes back to what is certain, to look for a model of the ontology alone. */
  restart(): void {
    this.steps = 0;
    this.#isStuck = false;
    this.#question = [];
    this.#askedAt = 0;
    if (!this.#recording) return;
    this.#choices.length = 0;
    this.#undo(this.#certain);
  }

  #model = { mark: this.#certain, choices: 0 };

  /** Adds a question's facts to the model that was found. */
  ask(question: ReadonlyArray<() => void>): void {
    this.steps = 0;
    this.#model = { mark: this.#mark(), choices: this.#choices.length };
    this.#question = question;
    this.#askedAt = this.#choices.length;
    question.forEach((state) => state());
  }

  /** Goes back to the model from before the question. False if the search has given that up. */
  retract(): boolean {
    if (this.#askedAt < this.#model.choices || this.#isStuck) return false;
    this.#choices.length = this.#model.choices;
    this.#undo(this.#model.mark);
    this.#question = [];
    return true;
  }
}

/** Fewest values first. */
const byChoices = Order.mapInput(
  Order.Number,
  ({ values }: { readonly values: ReadonlyArray<string> }) => values.length,
);

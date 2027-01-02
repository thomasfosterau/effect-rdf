/**
 * Immutable, indexed RDF datasets.
 *
 * A `Dataset` is a persistent set of quads. Pattern matching reads sorted
 * indexes, built the first time a dataset is matched, and an update shares
 * them with the dataset it came from. Datasets implement `Equal` (set equality — use
 * `Isomorphism.isomorphic` for blank-node-aware comparison), `Hash`,
 * `Iterable<Quad>` and `Pipeable`.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import { dual } from 'effect/Function';
import * as Equal from 'effect/Equal';
import * as Graph from 'effect/Graph';
import * as Hash from 'effect/Hash';
import * as HashMap from 'effect/HashMap';
import * as HashSet from 'effect/HashSet';
import { NodeInspectSymbol, type Inspectable } from 'effect/Inspectable';
import * as Iterable from 'effect/Iterable';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import { pipeArguments, type Pipeable } from 'effect/Pipeable';
import * as Predicate from 'effect/Predicate';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { MAX_DATASET_SIZE } from './internal/arbitrary.ts';
import * as Term from './Term.ts';
import { QuadIndex, type GroundPattern, type Position } from './internal/quadIndex.ts';
import { rdf } from './Vocab.ts';

/**
 * @since 0.1.0
 * @category symbols
 */
export const TypeId: unique symbol = Symbol.for('@thomasfosterau/effect-rdf/Dataset');

/**
 * @since 0.1.0
 * @category symbols
 */
export type TypeId = typeof TypeId;

type Index = HashMap.HashMap<string, HashMap.HashMap<string, Term.Quad>>;

type Spog = readonly [Index, Index, Index, Index];

/** Quads added to and removed from a dataset's base since it was built. */
interface Changes {
  readonly added: HashMap.HashMap<string, Term.Quad>;
  /** The added quads by the term at each position, built on first use. */
  index: Spog | undefined;
  /** The rows of the base that are removed. */
  readonly removed: HashMap.HashMap<number, true>;
}

/**
 * How a dataset holds its quads: a base that never changes, and the changes
 * made to it. Every part is worked out on first use, so parsing a document
 * and serializing it never pays for an index. What a dataset contains is
 * fixed; only the form it is held in is replaced.
 */
interface State {
  /** The quads of the base: as given, then (once needed) without duplicates. */
  quads: ReadonlyArray<Term.Quad>;
  isDistinct: boolean;
  index: QuadIndex | undefined;
  changes: Changes | undefined;
}

/**
 * @since 0.1.0
 * @category models
 */
export interface Dataset extends Iterable<Term.Quad>, Equal.Equal, Pipeable, Inspectable {
  readonly [TypeId]: TypeId;
  readonly size: number;
  /** @internal */
  readonly state: State;
}

/**
 * A quad pattern. Omitted positions, `undefined` and variables match any
 * term.
 *
 * @since 0.1.0
 * @category models
 */
export interface Pattern {
  readonly subject?: Term.Subject | Term.Variable;
  readonly predicate?: Term.Predicate | Term.Variable;
  readonly object?: Term.Object | Term.Variable;
  readonly graph?: Term.Graph | Term.Variable;
}

/** `isDataset` for a value already known to be an object. */
const hasDatasetTypeId = (input: Equal.Equal | Iterable<Term.Quad>): input is Dataset =>
  TypeId in input;

/** Combines two hashes (a multiply-rotate step); `distinct` finishes them with `avalanche`. */
const mix = (left: number, right: number): number =>
  Math.imul((left << 5) | (left >>> 27), 0x9e3779b1) ^ right;

/** The final mixing of a hash (MurmurHash3's), so that its low bits pick table slots well. */
const avalanche = (h: number): number => {
  let product = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  product = Math.imul(product ^ (product >>> 13), 0xc2b2ae35);
  return product ^ (product >>> 16);
};

/**
 * A hash of a subject or object (equal terms hash equally) that builds no
 * key: a term's own hash, which IRIs, blank nodes and literals compute from
 * their values and cache, and for a triple term, its parts'.
 */
const termHash = (term: Term.Term): number =>
  term instanceof Term.Triple
    ? mix(mix(termHash(term.subject), term.predicate[Hash.symbol]()), termHash(term.object))
    : // IRIs, blank nodes and literals hash their values and cache the result, so a node a
      // parser shares between statements (a description's subject) is hashed once
      term[Hash.symbol]();

/**
 * A quad's hash for `distinct`: its predicate and graph, usually shared
 * nodes, by their own cached hashes; its subject and object by `termHash`.
 * Each position is hashed the same way for every quad, so equal quads hash
 * equally.
 */
const quadHash = (quad: Term.Quad): number =>
  mix(
    mix(mix(termHash(quad.subject), quad.predicate[Hash.symbol]()), termHash(quad.object)),
    quad.graph[Hash.symbol](),
  );

/**
 * The distinct quads of `quads` (equal keys), keeping the first of each in
 * order: open addressing over their structural hashes, comparing keys only
 * when two hashes are equal, so that no key is built for quads that differ.
 */
const distinct = (quads: ReadonlyArray<Term.Quad>): ReadonlyArray<Term.Quad> => {
  const quadsLength = quads.length;
  if (quadsLength < 2) return quads;
  const mask = 2 ** Math.ceil(Math.log2(quadsLength * 2)) - 1;
  const hashes = new Int32Array(mask + 1);
  const slots = new Int32Array(mask + 1);
  const out: Array<Term.Quad> = [];
  quads.forEach((quad, index) => {
    const hash = avalanche(quadHash(quad));
    let masked = hash & mask;
    let duplicate = false;
    // Linear probing: step to the next slot until an empty one or an equal quad
    for (;;) {
      const slot = slots[masked] ?? 0;
      if (slot === 0) break;
      if (hashes[masked] === hash && (quads[slot - 1] ?? quad).key === quad.key) {
        duplicate = true;
        break;
      }
      masked = (masked + 1) & mask;
    }
    if (duplicate) return;
    hashes[masked] = hash;
    slots[masked] = index + 1;
    out.push(quad);
  });
  return out.length === quadsLength ? quads : out;
};

/** The distinct quads of the base, in the order first given. */
const baseQuads = (state: State): ReadonlyArray<Term.Quad> => {
  if (!state.isDistinct) {
    state.quads = distinct(state.quads);
    state.isDistinct = true;
  }
  return state.quads;
};

/** The index of the base, built the first time it is needed. */
const baseIndex = (state: State): QuadIndex => {
  if (state.index === undefined) {
    // Removes any duplicates itself
    state.index = new QuadIndex(state.quads);
    state.quads = state.index.quads;
    state.isDistinct = true;
  }
  return state.index;
};

/** Every quad: those of the base in order, then those added to it. */
const allQuads = (state: State): ReadonlyArray<Term.Quad> => {
  const quads = baseQuads(state);
  const { changes } = state;
  if (changes === undefined) return quads;
  const kept =
    HashMap.size(changes.removed) === 0
      ? quads.slice()
      : quads.filter((_quad, row) => !HashMap.has(changes.removed, row));
  HashMap.forEach(changes.added, (quad) => {
    kept.push(quad);
  });
  return kept;
};

const sizeOf = (state: State): number => {
  const { changes } = state;
  const size = baseQuads(state).length;
  return changes === undefined
    ? size
    : size + HashMap.size(changes.added) - HashMap.size(changes.removed);
};

const contains = (state: State, quad: Term.Quad): boolean => {
  const { changes } = state;
  if (changes !== undefined && HashMap.has(changes.added, quad.key)) return true;
  if (Array.isReadonlyArrayEmpty(state.quads)) return false;
  const row = baseIndex(state).rowOf(quad);
  return row >= 0 && (changes === undefined || !HashMap.has(changes.removed, row));
};

class DatasetImpl implements Dataset {
  readonly #state: State;
  constructor(state: State) {
    this.#state = state;
  }
  get [TypeId](): TypeId {
    return TypeId;
  }
  // Getters, so that a dataset's own properties do not depend on how it holds its quads
  get state(): State {
    return this.#state;
  }
  get size(): number {
    return sizeOf(this.#state);
  }
  [Symbol.iterator](): Iterator<Term.Quad> {
    return allQuads(this.#state)[Symbol.iterator]();
  }
  [Equal.symbol](that: Equal.Equal): boolean {
    if (!hasDatasetTypeId(that) || that.size !== this.size) return false;
    const theirs = that.state;
    return allQuads(this.#state).every((quad) => contains(theirs, quad));
  }
  [Hash.symbol](): number {
    return Hash.optimize(Iterable.reduce(this, 0, (h, quad) => (h + Hash.hash(quad)) | 0));
  }
  pipe() {
    return pipeArguments(this, arguments);
  }
  toString() {
    return toNQuads(this);
  }
  toJSON() {
    return {
      _id: 'Dataset',
      size: this.size,
      quads: globalThis.Array.from(this, (quad) => quad.toString()),
    };
  }
  [NodeInspectSymbol]() {
    return this.toJSON();
  }
}

const makeDataset = (
  quads: ReadonlyArray<Term.Quad>,
  isDistinct: boolean,
  index?: QuadIndex,
  changes?: Changes,
): Dataset => new DatasetImpl({ quads, isDistinct, index, changes });

const emptyIndex: Index = HashMap.empty();

const noChanges: Changes = {
  added: HashMap.empty(),
  index: undefined,
  removed: HashMap.empty(),
};

const addedIndex = (changes: Changes): Spog => {
  if (changes.index === undefined) {
    const batch = indexBatch([emptyIndex, emptyIndex, emptyIndex, emptyIndex]);
    HashMap.forEach(changes.added, batch.add);
    changes.index = batch.finish();
  }
  return changes.index;
};

/**
 * @since 0.1.0
 * @category guards
 */
export const isDataset = (input: unknown): input is Dataset => Predicate.hasProperty(input, TypeId);

/**
 * @since 0.1.0
 * @category constructors
 */
export const empty: Dataset = makeDataset([], true);

// -----------------------------------------------------------------------------
// Mutation (internal builder)
// -----------------------------------------------------------------------------

/**
 * A transient builder used by `mutate` to apply many updates efficiently.
 *
 * @since 0.1.0
 * @category models
 */
export interface Builder {
  readonly add: (quad: Term.Quad) => Builder;
  readonly addAll: (quads: Iterable<Term.Quad>) => Builder;
  readonly remove: (quad: Term.Quad) => Builder;
  readonly has: (quad: Term.Quad) => boolean;
  readonly size: () => number;
}

/** The inner maps of one index made mutable during a batch, by term key. */
type Transients = MutableHashMap.MutableHashMap<string, HashMap.HashMap<string, Term.Quad>>;

const transients = (): Transients => MutableHashMap.empty();

/** Updates to a dataset's four indexes, applied in place until `finish`. */
interface IndexBatch {
  readonly add: (quad: Term.Quad, key: string) => void;
  readonly remove: (quad: Term.Quad, key: string) => void;
  readonly finish: () => Spog;
}

const indexBatch = (spog: Spog): IndexBatch => {
  const idx: [Index, Index, Index, Index] = [
    HashMap.beginMutation(spog[0]),
    HashMap.beginMutation(spog[1]),
    HashMap.beginMutation(spog[2]),
    HashMap.beginMutation(spog[3]),
  ];
  // The inner maps this batch has made mutable, per position, so that adding
  // a quad updates its four inner maps in place instead of copying a path of
  // each (they are frozen again by `finish`).
  const open: [Transients, Transients, Transients, Transients] = [
    transients(),
    transients(),
    transients(),
    transients(),
  ];
  const inner = (index: 0 | 1 | 2 | 3, termKey: string): HashMap.HashMap<string, Term.Quad> => {
    const opened = open[index];
    const known = MutableHashMap.get(opened, termKey);
    if (Option.isSome(known)) return known.value;
    const map = HashMap.beginMutation(
      Option.getOrElse(HashMap.get(idx[index], termKey), () => HashMap.empty<string, Term.Quad>()),
    );
    // Stored in `idx[i]` by `close`, once the batch is done: setting it here,
    // still equal to the map it copies, is a no-op on effect 4.0.x, whose
    // `HashMap.set` keeps an existing value `Equal.equals` to the new one
    MutableHashMap.set(opened, termKey, map);
    return map;
  };
  // A mutable map is updated in place, so the results of `set` and `remove` are the map itself
  const addAt = (index: 0 | 1 | 2 | 3, termKey: string, key: string, quad: Term.Quad): void => {
    HashMap.set(inner(index, termKey), key, quad);
  };
  const removeAt = (index: 0 | 1 | 2 | 3, termKey: string, key: string): void => {
    if (MutableHashMap.has(open[index], termKey) || HashMap.has(idx[index], termKey)) {
      HashMap.remove(inner(index, termKey), key);
    }
  };
  const close = (index: 0 | 1 | 2 | 3): void => {
    MutableHashMap.forEach(open[index], (map, termKey) => {
      HashMap.endMutation(map);
      idx[index] =
        HashMap.size(map) === 0
          ? HashMap.remove(idx[index], termKey)
          : HashMap.set(idx[index], termKey, map);
    });
  };
  return {
    add(quad, key) {
      addAt(0, quad.subject.key, key, quad);
      addAt(1, quad.predicate.key, key, quad);
      addAt(2, quad.object.key, key, quad);
      addAt(3, quad.graph.key, key, quad);
    },
    remove(quad, key) {
      removeAt(0, quad.subject.key, key);
      removeAt(1, quad.predicate.key, key);
      removeAt(2, quad.object.key, key);
      removeAt(3, quad.graph.key, key);
    },
    finish() {
      close(0);
      close(1);
      close(2);
      close(3);
      return [
        HashMap.endMutation(idx[0]),
        HashMap.endMutation(idx[1]),
        HashMap.endMutation(idx[2]),
        HashMap.endMutation(idx[3]),
      ];
    },
  };
};

/**
 * How many changes a base of `size` quads takes before it is built again
 * with them. In proportion to the base, so that a run of updates costs a
 * constant number of rebuilds of each quad.
 */
const maxChanges = (size: number): number => 256 + size / 2;

const countChanges = (changes: Changes): number =>
  HashMap.size(changes.added) + HashMap.size(changes.removed);

/** The changes a dataset has, after making them its base if there are too many to add to. */
const settledChanges = (state: State): Changes => {
  const { changes } = state;
  if (changes === undefined) return noChanges;
  if (countChanges(changes) <= maxChanges(state.quads.length)) return changes;
  state.quads = allQuads(state);
  state.isDistinct = true;
  state.index = undefined;
  state.changes = undefined;
  return noChanges;
};

/** The dataset `state` holds, with `added` (none of which it has) and without `removed` (all of which it has). */
const change = (
  state: State,
  added: ReadonlyMap<string, Term.Quad>,
  removed: ReadonlyMap<string, Term.Quad>,
): Dataset => {
  const changes = settledChanges(state);
  if (added.size + removed.size > maxChanges(state.quads.length)) {
    const kept =
      removed.size === 0
        ? allQuads(state).slice()
        : allQuads(state).filter((quad) => !removed.has(quad.key));
    added.forEach((quad) => kept.push(quad));
    return makeDataset(kept, true);
  }
  const index = baseIndex(state);
  const batch = changes.index === undefined ? undefined : indexBatch(changes.index);
  let quads = HashMap.beginMutation(changes.added);
  let rows = HashMap.beginMutation(changes.removed);
  removed.forEach((quad, key) => {
    if (HashMap.has(quads, key)) {
      quads = HashMap.remove(quads, key);
      batch?.remove(quad, key);
    } else {
      rows = HashMap.set(rows, index.rowOf(quad), true);
    }
  });
  added.forEach((quad, key) => {
    // A removed quad of the base is put back in its place
    const row = index.rowOf(quad);
    if (row >= 0) {
      rows = HashMap.remove(rows, row);
    } else {
      quads = HashMap.set(quads, key, quad);
      batch?.add(quad, key);
    }
  });
  return makeDataset(index.quads, true, index, {
    added: HashMap.endMutation(quads),
    index: batch?.finish(),
    removed: HashMap.endMutation(rows),
  });
};

/**
 * Applies a batch of updates to a dataset using a transient builder.
 *
 * @since 0.1.0
 * @category combinators
 */
export const mutate: {
  (f: (builder: Builder) => void): (self: Dataset) => Dataset;
  (self: Dataset, f: (builder: Builder) => void): Dataset;
} = dual(2, (self: Dataset, transform: (builder: Builder) => void): Dataset => {
  const { state } = self;
  // The net changes: `added` holds no quad of `self`, and `removed` nothing else
  const added = new Map<string, Term.Quad>();
  const removed = new Map<string, Term.Quad>();
  const builder: Builder = {
    add(quad) {
      const key = quad.key;
      if (!removed.delete(key) && !added.has(key) && !contains(state, quad)) added.set(key, quad);
      return builder;
    },
    addAll(iterable) {
      Iterable.forEach(iterable, (quad) => {
        builder.add(quad);
      });
      return builder;
    },
    remove(quad) {
      const key = quad.key;
      if (!added.delete(key) && contains(state, quad)) removed.set(key, quad);
      return builder;
    },
    has: (quad) => added.has(quad.key) || (!removed.has(quad.key) && contains(state, quad)),
    size: () => self.size + added.size - removed.size,
  };
  transform(builder);
  return added.size + removed.size === 0 ? self : change(state, added, removed);
});

// -----------------------------------------------------------------------------
// Constructors
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category constructors
 */
export const fromIterable = (quads: Iterable<Term.Quad>): Dataset =>
  hasDatasetTypeId(quads) ? quads : makeDataset(globalThis.Array.from(quads), false);

/**
 * @since 0.1.0
 * @category constructors
 */
export const make = (...quads: ReadonlyArray<Term.Quad>): Dataset => fromIterable(quads);

/**
 * Creates a dataset from triples, placing them in the given graph (the
 * default graph when omitted).
 *
 * @since 0.1.0
 * @category constructors
 */
export const fromTriples = (
  triples: Iterable<Term.Triple>,
  graph: Term.Graph = Term.defaultGraph,
): Dataset =>
  fromIterable(
    globalThis.Array.from(
      triples,
      (triple) => new Term.Quad(triple.subject, triple.predicate, triple.object, graph),
    ),
  );

// -----------------------------------------------------------------------------
// Updates
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category combinators
 */
export const add: {
  (quad: Term.Quad): (self: Dataset) => Dataset;
  (self: Dataset, quad: Term.Quad): Dataset;
} = dual(2, (self: Dataset, quad: Term.Quad): Dataset =>
  mutate(self, (builder) => builder.add(quad)),
);

/**
 * @since 0.1.0
 * @category combinators
 */
export const addAll: {
  (quads: Iterable<Term.Quad>): (self: Dataset) => Dataset;
  (self: Dataset, quads: Iterable<Term.Quad>): Dataset;
} = dual(2, (self: Dataset, quads: Iterable<Term.Quad>): Dataset =>
  mutate(self, (builder) => builder.addAll(quads)),
);

/**
 * @since 0.1.0
 * @category combinators
 */
export const remove: {
  (quad: Term.Quad): (self: Dataset) => Dataset;
  (self: Dataset, quad: Term.Quad): Dataset;
} = dual(2, (self: Dataset, quad: Term.Quad): Dataset =>
  mutate(self, (builder) => builder.remove(quad)),
);

/**
 * Removes every quad matching a pattern.
 *
 * @since 0.1.0
 * @category combinators
 */
export const removeMatches: {
  (pattern: Pattern): (self: Dataset) => Dataset;
  (self: Dataset, pattern: Pattern): Dataset;
} = dual(2, (self: Dataset, pattern: Pattern): Dataset => {
  const matches = match(self, pattern);
  return Array.isReadonlyArrayEmpty(matches)
    ? self
    : mutate(self, (builder) => matches.forEach(builder.remove));
});

// -----------------------------------------------------------------------------
// Queries
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category predicates
 */
export const has: {
  (quad: Term.Quad): (self: Dataset) => boolean;
  (self: Dataset, quad: Term.Quad): boolean;
} = dual(2, (self: Dataset, quad: Term.Quad): boolean => contains(self.state, quad));

/**
 * @since 0.1.0
 * @category predicates
 */
export const isEmpty = (self: Dataset): boolean => self.size === 0;

/** The bound terms of a pattern: omitted positions and variables match any term. */
const groundPattern = (pattern: Pattern): GroundPattern => {
  const { subject, predicate, object, graph } = pattern;
  // A join looks up a pattern for every solution: one without variables is used as it is
  if (!(isOpen(subject) || isOpen(predicate) || isOpen(object) || isOpen(graph))) return pattern;
  return {
    ...(subject !== undefined && !Term.isVariable(subject) && { subject }),
    ...(predicate !== undefined && !Term.isVariable(predicate) && { predicate }),
    ...(object !== undefined && !Term.isVariable(object) && { object }),
    ...(graph !== undefined && !Term.isVariable(graph) && { graph }),
  };
};

const isOpen = (term?: Term.Term): boolean => term !== undefined && Term.isVariable(term);

/** A bound position of a pattern, with the key its term must have. */
interface Check {
  readonly position: Position;
  readonly key: string;
}

const checksOf = (pattern: GroundPattern): ReadonlyArray<Check> => {
  const checks: Array<Check> = [];
  const check = (position: Position, term?: Term.Term): void => {
    if (term !== undefined) checks.push({ position, key: term.key });
  };
  check(0, pattern.subject);
  check(1, pattern.predicate);
  check(2, pattern.object);
  check(3, pattern.graph);
  return checks;
};

/** Where a pattern's matches among the added quads are: a map, and the checks its quads must still pass. */
interface AddedMatches {
  readonly source: HashMap.HashMap<string, Term.Quad>;
  readonly checks: ReadonlyArray<Check>;
}

/** The smallest inner map of the pattern's bound positions; `None` when a bound term is in no added quad. */
const matchingAdded = (changes: Changes, pattern: GroundPattern): Option.Option<AddedMatches> => {
  const checks = checksOf(pattern);
  if (Array.isReadonlyArrayEmpty(checks)) return Option.some({ source: changes.added, checks });
  const index = addedIndex(changes);
  let source = changes.added;
  const known = checks.every((check) => {
    const inner = HashMap.get(index[check.position], check.key);
    if (Option.isNone(inner)) return false;
    if (HashMap.size(inner.value) < HashMap.size(source)) source = inner.value;
    return true;
  });
  return known ? Option.some({ source, checks }) : Option.none();
};

/** The key of a quad's term at a position, without building the other positions' keys. */
const keyAt = (quad: Term.Quad, position: Position): string => {
  if (position === 0) return quad.subject.key;
  if (position === 1) return quad.predicate.key;
  return position === 2 ? quad.object.key : quad.graph.key;
};

const passes = (checks: ReadonlyArray<Check>) => (quad: Term.Quad) =>
  checks.every(({ position, key }) => keyAt(quad, position) === key);

/** The matches of a pattern in the base, read one by one from its index. */
const matchBase = (state: State, pattern: GroundPattern): Iterable<Term.Quad> => {
  const index = baseIndex(state);
  const { quads } = index;
  const found = index.find(pattern);
  const removed = state.changes?.removed;
  return {
    [Symbol.iterator]: () => {
      let next = found.low;
      return {
        next: (): IteratorResult<Term.Quad> => {
          while (next < found.high) {
            const row = found.ordering[next++] ?? 0;
            const quad = quads[row];
            if (
              quad !== undefined &&
              index.accepts(found, row) &&
              (removed === undefined || !HashMap.has(removed, row))
            ) {
              index.lastRead = row;
              return { done: false, value: quad };
            }
          }
          return { done: true, value: undefined };
        },
      };
    },
  };
};

/**
 * The quads matching a pattern, read lazily from the most selective index:
 * the dataset is immutable, so the iteration sees exactly what `match` would.
 *
 * @internal
 */
export const matchLazy = (self: Dataset, pattern: Pattern): Iterable<Term.Quad> => {
  const { state } = self;
  const bound = groundPattern(pattern);
  const base = matchBase(state, bound);
  if (state.changes === undefined) return base;
  const added = matchingAdded(state.changes, bound);
  return Option.isNone(added)
    ? base
    : Iterable.appendAll(
        base,
        Iterable.filter(HashMap.values(added.value.source), passes(added.value.checks)),
      );
};

/**
 * An upper bound of the number of quads matching a pattern: the size of its
 * most selective index, read without scanning a quad. For a dataset that was
 * not updated it is exact unless the pattern names a graph and another term.
 *
 * @internal
 */
export const estimate = (self: Dataset, pattern: Pattern): number => {
  const { state } = self;
  const bound = groundPattern(pattern);
  const { low, high } = baseIndex(state).find(bound);
  if (state.changes === undefined) return high - low;
  return Option.match(matchingAdded(state.changes, bound), {
    onNone: () => high - low,
    onSome: ({ source }) => high - low + HashMap.size(source),
  });
};

/**
 * Returns all quads matching a pattern, using the most selective index.
 *
 * @since 0.1.0
 * @category queries
 */
export const match: {
  (pattern: Pattern): (self: Dataset) => ReadonlyArray<Term.Quad>;
  (self: Dataset, pattern: Pattern): ReadonlyArray<Term.Quad>;
} = dual(2, (self: Dataset, pattern: Pattern): ReadonlyArray<Term.Quad> =>
  globalThis.Array.from(matchLazy(self, pattern)),
);

/**
 * Counts the quads matching a pattern, without collecting them: for a
 * dataset that was not updated, a pattern that names no graph is counted
 * without reading a quad.
 *
 * @since 0.1.0
 * @category queries
 */
export const count: {
  (pattern: Pattern): (self: Dataset) => number;
  (self: Dataset, pattern: Pattern): number;
} = dual(2, (self: Dataset, pattern: Pattern): number => {
  const { state } = self;
  if (state.changes === undefined) {
    const found = baseIndex(state).find(groundPattern(pattern));
    if (found.exact) return found.high - found.low;
  }
  return Iterable.size(matchLazy(self, pattern));
});

/**
 * Returns a dataset containing only the quads matching a pattern.
 *
 * @since 0.1.0
 * @category queries
 */
export const filterMatches: {
  (pattern: Pattern): (self: Dataset) => Dataset;
  (self: Dataset, pattern: Pattern): Dataset;
} = dual(2, (self: Dataset, pattern: Pattern): Dataset => fromIterable(match(self, pattern)));

/**
 * The objects of all quads with the given subject and predicate (in any
 * graph unless one is specified).
 *
 * @since 0.1.0
 * @category queries
 */
export const objectsOf = (
  self: Dataset,
  subject: Term.Subject,
  predicate: Term.Predicate,
  graph?: Term.Graph,
): ReadonlyArray<Term.Object> =>
  uniqueTerms(
    match(self, graph === undefined ? { subject, predicate } : { subject, predicate, graph }).map(
      (quad) => quad.object,
    ),
  );

/**
 * The first object of a subject/predicate pair, if any.
 *
 * @since 0.1.0
 * @category queries
 */
export const objectOf = (
  self: Dataset,
  subject: Term.Subject,
  predicate: Term.Predicate,
  graph?: Term.Graph,
): Option.Option<Term.Object> =>
  Option.fromNullishOr(
    match(self, graph === undefined ? { subject, predicate } : { subject, predicate, graph })[0]
      ?.object,
  );

/**
 * The subjects of all quads with the given predicate and object.
 *
 * @since 0.1.0
 * @category queries
 */
export const subjectsOf = (
  self: Dataset,
  predicate: Term.Predicate,
  object: Term.Object,
  graph?: Term.Graph,
): ReadonlyArray<Term.Subject> =>
  uniqueTerms(
    match(self, graph === undefined ? { predicate, object } : { predicate, object, graph }).map(
      (quad) => quad.subject,
    ),
  );

const uniqueTerms = <T extends Term.Term>(terms: ReadonlyArray<T>): ReadonlyArray<T> => {
  if (terms.length < 2) return terms;
  return uniqueByKey(terms);
};

/** The first of each group of values with equal keys, in order. */
const uniqueByKey = <T extends { readonly key: string }>(values: Iterable<T>): Array<T> => {
  const seen = MutableHashMap.empty<string, T>();
  Iterable.forEach(values, (value) => {
    if (!MutableHashMap.has(seen, value.key)) MutableHashMap.set(seen, value.key, value);
  });
  return Array.fromIterable(MutableHashMap.values(seen));
};

const termsAt = <T extends Term.Term>(
  self: Dataset,
  position: Position,
  pick: (q: Term.Quad) => T,
): ReadonlyArray<T> => {
  const { state } = self;
  const index = baseIndex(state);
  const { changes } = state;
  const removed = changes?.removed;
  const out: Array<T> = [];
  for (const row of index.representatives(
    position,
    (candidate) => removed === undefined || !HashMap.has(removed, candidate),
  )) {
    const quad = index.quads[row];
    if (quad !== undefined) out.push(pick(quad));
  }
  if (changes === undefined) return out;
  // An inner map is removed from the index when its last quad goes, so each holds one
  HashMap.forEach(addedIndex(changes)[position], (inner) => {
    Option.map(Iterable.head(HashMap.values(inner)), (quad) => out.push(pick(quad)));
  });
  return uniqueTerms(out);
};

/**
 * All distinct subjects.
 *
 * @since 0.1.0
 * @category queries
 */
export const subjects = (self: Dataset): ReadonlyArray<Term.Subject> =>
  termsAt(self, 0, (quad) => quad.subject);

/**
 * All distinct predicates.
 *
 * @since 0.1.0
 * @category queries
 */
export const predicates = (self: Dataset): ReadonlyArray<Term.Predicate> =>
  termsAt(self, 1, (quad) => quad.predicate);

/**
 * All distinct objects.
 *
 * @since 0.1.0
 * @category queries
 */
export const objects = (self: Dataset): ReadonlyArray<Term.Object> =>
  termsAt(self, 2, (quad) => quad.object);

/**
 * All distinct graph names (including the default graph if it is non-empty).
 *
 * @since 0.1.0
 * @category queries
 */
export const graphs = (self: Dataset): ReadonlyArray<Term.Graph> =>
  termsAt(self, 3, (quad) => quad.graph);

/**
 * The quads of one graph.
 *
 * @since 0.1.0
 * @category queries
 */
export const graph: {
  (graph: Term.Graph): (self: Dataset) => Dataset;
  (self: Dataset, graph: Term.Graph): Dataset;
} = dual(2, (self: Dataset, graphName: Term.Graph): Dataset =>
  filterMatches(self, { graph: graphName }),
);

/**
 * The triples of the dataset, ignoring graph names (duplicates across graphs
 * are merged).
 *
 * @since 0.1.0
 * @category conversions
 */
export const triples = (self: Dataset): ReadonlyArray<Term.Triple> => {
  return uniqueByKey(Iterable.map(self, (quad) => quad.triple));
};

/**
 * Moves every quad into a single graph.
 *
 * @since 0.1.0
 * @category combinators
 */
export const withGraph: {
  (graph: Term.Graph): (self: Dataset) => Dataset;
  (self: Dataset, graph: Term.Graph): Dataset;
} = dual(2, (self: Dataset, graphName: Term.Graph): Dataset =>
  fromIterable(
    globalThis.Array.from(
      self,
      (quad) => new Term.Quad(quad.subject, quad.predicate, quad.object, graphName),
    ),
  ),
);

/**
 * Reads an RDF collection (`rdf:first`/`rdf:rest` list) starting at `head`.
 * Returns `None` if the list is malformed (missing or multiple `first`/`rest`
 * values, or cyclic).
 *
 * @since 0.1.0
 * @category queries
 */
export const list = (
  self: Dataset,
  head: Term.Object,
  graphName?: Term.Graph,
): Option.Option<ReadonlyArray<Term.Object>> => {
  const items: Array<Term.Object> = [];
  const seen = MutableHashSet.empty<string>();
  let node: Term.Object = head;
  let wellFormed = true;
  // Follow `rdf:rest` to `rdf:nil`, stopping at a literal, a cycle or a node without one value each
  for (;;) {
    const current = node;
    if (Term.isNamedNode(current) && current.value === rdf.nil.value) break;
    if (Term.isLiteral(current) || MutableHashSet.has(seen, current.key)) {
      wellFormed = false;
      break;
    }
    MutableHashSet.add(seen, current.key);
    const first = objectsOf(self, current, rdf.first, graphName);
    const rest = objectsOf(self, current, rdf.rest, graphName);
    if (
      !Array.isReadonlyArrayNonEmpty(first) ||
      !Array.isReadonlyArrayNonEmpty(rest) ||
      first.length !== 1 ||
      rest.length !== 1
    ) {
      wellFormed = false;
      break;
    }
    items.push(first[0]);
    node = rest[0];
  }
  return wellFormed ? Option.some(items) : Option.none();
};

// -----------------------------------------------------------------------------
// Set operations and folds
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category combinators
 */
export const union: {
  (that: Dataset): (self: Dataset) => Dataset;
  (self: Dataset, that: Dataset): Dataset;
} = dual(2, (self: Dataset, that: Dataset): Dataset =>
  self.size >= that.size ? addAll(self, that) : addAll(that, self),
);

/**
 * @since 0.1.0
 * @category combinators
 */
export const intersection: {
  (that: Dataset): (self: Dataset) => Dataset;
  (self: Dataset, that: Dataset): Dataset;
} = dual(2, (self: Dataset, that: Dataset): Dataset => filter(self, (quad) => has(that, quad)));

/**
 * @since 0.1.0
 * @category combinators
 */
export const difference: {
  (that: Dataset): (self: Dataset) => Dataset;
  (self: Dataset, that: Dataset): Dataset;
} = dual(2, (self: Dataset, that: Dataset): Dataset =>
  mutate(self, (builder) => {
    Iterable.forEach(that, (quad) => {
      builder.remove(quad);
    });
  }),
);

/**
 * @since 0.1.0
 * @category combinators
 */
export const filter: {
  (predicate: (quad: Term.Quad) => boolean): (self: Dataset) => Dataset;
  (self: Dataset, predicate: (quad: Term.Quad) => boolean): Dataset;
} = dual(2, (self: Dataset, predicate: (quad: Term.Quad) => boolean): Dataset =>
  makeDataset(
    allQuads(self.state).filter((quad) => predicate(quad)),
    true,
  ),
);

/**
 * @since 0.1.0
 * @category combinators
 */
export const map: {
  (f: (quad: Term.Quad) => Term.Quad): (self: Dataset) => Dataset;
  (self: Dataset, f: (quad: Term.Quad) => Term.Quad): Dataset;
} = dual(2, (self: Dataset, transform: (quad: Term.Quad) => Term.Quad): Dataset =>
  fromIterable(allQuads(self.state).map((quad) => transform(quad))),
);

/**
 * `map` for a function that keeps different quads different, so that no
 * duplicates are looked for.
 *
 * @internal
 */
export const mapInjective = (self: Dataset, transform: (quad: Term.Quad) => Term.Quad): Dataset =>
  makeDataset(
    allQuads(self.state).map((quad) => transform(quad)),
    true,
  );

/**
 * A dataset of quads known to be distinct, which it does not check.
 *
 * @internal
 */
export const fromDistinct = (quads: ReadonlyArray<Term.Quad>): Dataset => makeDataset(quads, true);

/**
 * @since 0.1.0
 * @category combinators
 */
export const flatMap: {
  (f: (quad: Term.Quad) => Iterable<Term.Quad>): (self: Dataset) => Dataset;
  (self: Dataset, f: (quad: Term.Quad) => Iterable<Term.Quad>): Dataset;
} = dual(2, (self: Dataset, transform: (quad: Term.Quad) => Iterable<Term.Quad>): Dataset =>
  fromIterable(allQuads(self.state).flatMap((quad) => globalThis.Array.from(transform(quad)))),
);

/**
 * @since 0.1.0
 * @category folding
 */
export const reduce: {
  <B>(initial: B, f: (acc: B, quad: Term.Quad) => B): (self: Dataset) => B;
  <B>(self: Dataset, initial: B, f: (acc: B, quad: Term.Quad) => B): B;
} = dual(3, <B>(self: Dataset, initial: B, transform: (acc: B, quad: Term.Quad) => B): B =>
  Iterable.reduce(self, initial, (acc, quad) => transform(acc, quad)),
);

/**
 * @since 0.1.0
 * @category predicates
 */
export const some: {
  (predicate: (quad: Term.Quad) => boolean): (self: Dataset) => boolean;
  (self: Dataset, predicate: (quad: Term.Quad) => boolean): boolean;
} = dual(2, (self: Dataset, predicate: (quad: Term.Quad) => boolean): boolean =>
  Iterable.some(self, (quad) => predicate(quad)),
);

/**
 * @since 0.1.0
 * @category predicates
 */
export const every: {
  (predicate: (quad: Term.Quad) => boolean): (self: Dataset) => boolean;
  (self: Dataset, predicate: (quad: Term.Quad) => boolean): boolean;
} = dual(
  2,
  (self: Dataset, predicate: (quad: Term.Quad) => boolean): boolean =>
    !Iterable.some(self, (quad) => !predicate(quad)),
);

/**
 * Whether every quad of `self` is in `that`.
 *
 * @since 0.1.0
 * @category predicates
 */
export const isSubset: {
  (that: Dataset): (self: Dataset) => boolean;
  (self: Dataset, that: Dataset): boolean;
} = dual(2, (self: Dataset, that: Dataset): boolean => every(self, (quad) => has(that, quad)));

// -----------------------------------------------------------------------------
// Conversions
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category conversions
 */
export const toArray = (self: Dataset): ReadonlyArray<Term.Quad> => globalThis.Array.from(self);

/**
 * The quads in a deterministic order (graph, subject, predicate, object).
 *
 * @since 0.1.0
 * @category conversions
 */
export const toSortedArray = (self: Dataset): ReadonlyArray<Term.Quad> =>
  Array.sort(self, Term.compareQuads);

/**
 * Serialises to canonical, sorted N-Quads (one statement per line).
 *
 * @since 0.1.0
 * @category conversions
 */
export const toNQuads = (self: Dataset): string =>
  toSortedArray(self)
    .map((quad) => `${quad.toString()}\n`)
    .join('');

/**
 * Schema of a dataset; its JSON codec is an array of `TermJson.Quad`s in
 * `toSortedArray` order, so encoding is deterministic.
 *
 * @since 0.1.0
 * @category schemas
 */
export const DatasetSchema: Schema.declare<Dataset> = Schema.declare(isDataset, {
  identifier: 'Dataset',
  // An array of JSON quads in `toSortedArray` order, so encoding is deterministic.
  toCodecJson: () =>
    Schema.link<Dataset>()(
      Schema.Array(Term.QuadSchema),
      SchemaTransformation.transform({ decode: fromIterable, encode: toSortedArray }),
    ),
  // Up to a dozen generated quads, whose terms are drawn from small pools so they share
  // subjects, objects and graphs.
  toCodecArbitrary: () =>
    Schema.link<Dataset>()(
      Schema.Array(Term.QuadSchema).check(Schema.isMaxLength(MAX_DATASET_SIZE)),
      SchemaTransformation.transform({ decode: fromIterable, encode: toSortedArray }),
    ),
});

/**
 * The type `DatasetSchema` decodes to.
 *
 * @since 0.1.0
 * @category schemas
 */
export type DatasetSchema = typeof DatasetSchema.Type;

// -----------------------------------------------------------------------------
// Graph algorithms
// -----------------------------------------------------------------------------

/**
 * Options for `toGraph`.
 *
 * @since 0.1.0
 * @category graphs
 */
export interface ToGraphOptions {
  /** Only these predicates become edges (e.g. `[rdfs.subClassOf]`); all of them when omitted. */
  readonly predicates?: ReadonlyArray<Term.NamedNode>;
  /** Only quads in this graph; every graph when omitted. */
  readonly graph?: Term.Graph;
  /** Whether literal objects become nodes (default `false`: their quads are left out). */
  readonly literals?: boolean;
}

/**
 * A dataset as an `effect/Graph` directed graph, with the lookup from terms
 * to node indices that graph algorithms start from.
 *
 * @since 0.1.0
 * @category graphs
 */
export interface TermGraph {
  /** Nodes are the subjects and objects; each quad is an edge labelled with its predicate. */
  readonly graph: Graph.DirectedGraph<Term.Subject | Term.Object, Term.NamedNode>;
  /** Each term's node index. */
  readonly nodes: HashMap.HashMap<Term.Subject | Term.Object, Graph.NodeIndex>;
}

/**
 * Converts a dataset to an `effect/Graph` directed graph for graph
 * algorithms — topological order of a class hierarchy, cycle detection,
 * shortest paths, reachability, connected components. Every subject and
 * object becomes one node (equal terms share it) and every quad an edge
 * from its subject to its object, labelled with its predicate; triple terms
 * are nodes, not expanded.
 *
 * @since 0.1.0
 * @category graphs
 */
export const toGraph = (self: Dataset, options: ToGraphOptions = {}): TermGraph => {
  const keep =
    options.predicates === undefined ? undefined : HashSet.fromIterable(options.predicates);
  const edges = Array.filter(
    options.graph === undefined ? Array.fromIterable(self) : match(self, { graph: options.graph }),
    (quad) =>
      (keep === undefined || HashSet.has(keep, quad.predicate)) &&
      (options.literals === true || !Term.isLiteral(quad.object)),
  );
  let nodes = HashMap.empty<Term.Subject | Term.Object, Graph.NodeIndex>();
  const directed = Graph.directed<Term.Subject | Term.Object, Term.NamedNode>((mutable) => {
    // Equal terms share a node: `nodes` is keyed by term value.
    const nodeOf = (term: Term.Subject | Term.Object): Graph.NodeIndex =>
      Option.getOrElse(HashMap.get(nodes, term), () => {
        const added = Graph.addNode(mutable, term);
        nodes = HashMap.set(nodes, term, added);
        return added;
      });
    Array.forEach(edges, (edge) => {
      Graph.addEdge(mutable, nodeOf(edge.subject), nodeOf(edge.object), edge.predicate);
    });
    return undefined;
  });
  return { graph: directed, nodes };
};

/**
 * Converts a directed graph whose nodes are terms and whose edges are
 * predicates back to a dataset: each edge becomes a quad in `graphName` (the
 * default graph when omitted). Edges from a node that cannot be a subject
 * (a literal) are left out.
 *
 * @since 0.1.0
 * @category graphs
 */
export const fromGraph = (
  source: Graph.DirectedGraph<Term.Subject | Term.Object, Term.NamedNode>,
  graphName: Term.Graph = Term.defaultGraph,
): Dataset =>
  fromIterable(
    Array.flatMap(Array.fromIterable(Graph.edges(source)), ([, edge]) => {
      const subject = Graph.getNode(source, edge.source);
      const object = Graph.getNode(source, edge.target);
      return Option.isSome(subject) && Option.isSome(object) && Term.isSubject(subject.value)
        ? [Term.quad(subject.value, edge.data, object.value, graphName)]
        : [];
    }),
  );

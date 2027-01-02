/**
 * An index over a fixed list of quads. Terms are numbered, and each index is
 * the row numbers sorted by three of a quad's positions, so the matches of
 * any subject, predicate and object are one range, found by binary search.
 *
 * @internal
 */
import * as Term from '../Term.ts';

/** A position of a quad: subject, predicate, object or graph. */
export type Position = 0 | 1 | 2 | 3;

/** The terms a quad must have; an omitted position matches any term. */
export interface GroundPattern {
  readonly subject?: Term.Term;
  readonly predicate?: Term.Term;
  readonly object?: Term.Term;
  readonly graph?: Term.Term;
}

/** No term, or a term in no quad. */
const NONE = -1;
/** The number of a pattern's term that is in no quad. */
const MISSING = -2;

const at = (values: Int32Array, index: number): number => values[index] ?? 0;

/** The numbers of the terms seen so far. Equal terms (equal keys) have equal numbers. */
export class TermIds {
  // The common kinds are looked up by value, which spares building their keys
  private readonly iris = new Map<string, number>();
  private readonly blanks = new Map<string, number>();
  private readonly strings = new Map<string, number>();
  private readonly others = new Map<string, number>();
  size = 0;

  /** The number of `term`, or `NONE`. */
  get(term: Term.Term): number {
    if (Term.isNamedNode(term)) return this.iris.get(term.value) ?? NONE;
    if (Term.isBlankNode(term)) return this.blanks.get(term.value) ?? NONE;
    if (Term.isLiteral(term) && isPlain(term)) return this.strings.get(term.value) ?? NONE;
    return this.others.get(term.key) ?? NONE;
  }

  /** The number of `term`, giving it the next one if it is new. */
  add(term: Term.Term): number {
    if (Term.isNamedNode(term)) return this.addTo(this.iris, term.value);
    if (Term.isBlankNode(term)) return this.addTo(this.blanks, term.value);
    if (Term.isLiteral(term) && isPlain(term)) return this.addTo(this.strings, term.value);
    return this.addTo(this.others, term.key);
  }

  private addTo(map: Map<string, number>, key: string): number {
    const known = map.get(key);
    if (known !== undefined) return known;
    const id = this.size++;
    map.set(key, id);
    return id;
  }
}

const isPlain = (literal: Term.Literal): boolean =>
  literal.language === '' && literal.datatype.value === Term.XSD_STRING;

/** Row numbers in some order, and where the rows of each term at its first position start. */
interface Ordering {
  readonly rows: Int32Array;
  readonly starts: Int32Array;
}

/** The rows `ordering[low]` to `ordering[high - 1]`. */
interface Range {
  readonly ordering: Int32Array;
  readonly low: number;
  readonly high: number;
}

/** A range of which the rows `accepts` allows match. */
export interface Matches extends Range {
  /** The terms still to check: `NONE` where any will do. All `NONE` when `exact`. */
  readonly subject: number;
  readonly predicate: number;
  readonly object: number;
  readonly graph: number;
  readonly exact: boolean;
}

/** The term numbers of each row, by position. */
type Columns = readonly [Int32Array, Int32Array, Int32Array, Int32Array];

/** `ids.add`, without a lookup for the same term twice running. */
const rememberLast = (ids: TermIds): ((term: Term.Term) => number) => {
  let last: Term.Term | undefined;
  let lastId = 0;
  return (term) => {
    if (term !== last) {
      last = term;
      lastId = ids.add(term);
    }
    return lastId;
  };
};

const copyInto = (from: Int32Array, to: Int32Array): Int32Array => {
  to.set(from);
  return to;
};

/**
 * Distinct rows of term numbers, in the order added: open addressing, where a
 * slot holds a row number plus one.
 */
export class RowTable {
  size = 0;
  private capacity: number;
  private held: Columns;
  private slots: Int32Array;

  /** A table with room for `capacity` rows before it first grows. */
  constructor(capacity: number) {
    this.capacity = capacity;
    this.held = columnsOf(capacity);
    this.slots = slotsFor(capacity);
  }

  /** The rows, by position. */
  get columns(): Columns {
    const { size, held } = this;
    if (size === this.capacity) return held;
    const [subjects, predicates, objects, graphs] = held;
    return [
      subjects.slice(0, size),
      predicates.slice(0, size),
      objects.slice(0, size),
      graphs.slice(0, size),
    ];
  }

  /** The number of the term at a position of a row. */
  at(position: Position, row: number): number {
    return at(this.held[position], row);
  }

  /** Adds a row, unless it is there already; whether it was added. */
  add(subject: number, predicate: number, object: number, graph: number): boolean {
    if (this.size === this.capacity) this.grow();
    const { slots } = this;
    const [subjects, predicates, objects, graphs] = this.held;
    const mask = slots.length - 1;
    let slot = hashRow(subject, predicate, object, graph) & mask;
    for (let row = at(slots, slot) - 1; row >= 0; row = at(slots, slot) - 1) {
      if (
        subjects[row] === subject &&
        objects[row] === object &&
        predicates[row] === predicate &&
        graphs[row] === graph
      ) {
        return false;
      }
      slot = (slot + 1) & mask;
    }
    subjects[this.size] = subject;
    predicates[this.size] = predicate;
    objects[this.size] = object;
    graphs[this.size] = graph;
    slots[slot] = ++this.size;
    return true;
  }

  private grow(): void {
    this.capacity = Math.max(16, this.capacity * 2);
    const [subjects, predicates, objects, graphs] = this.held;
    const [nextSubjects, nextPredicates, nextObjects, nextGraphs] = columnsOf(this.capacity);
    this.held = [
      copyInto(subjects, nextSubjects),
      copyInto(predicates, nextPredicates),
      copyInto(objects, nextObjects),
      copyInto(graphs, nextGraphs),
    ];
    this.slots = slotsFor(this.capacity);
    const mask = this.slots.length - 1;
    for (let row = 0; row < this.size; row++) {
      let slot =
        hashRow(at(subjects, row), at(predicates, row), at(objects, row), at(graphs, row)) & mask;
      while (this.slots[slot] !== 0) slot = (slot + 1) & mask;
      this.slots[slot] = row + 1;
    }
  }
}

const columnsOf = (length: number): Columns => [
  new Int32Array(length),
  new Int32Array(length),
  new Int32Array(length),
  new Int32Array(length),
];

/** Slots for `capacity` rows: a power of two, at most half full. */
const slotsFor = (capacity: number): Int32Array =>
  new Int32Array(2 ** Math.ceil(Math.log2(Math.max(capacity, 1) * 2)));

/** A term and its number (`NONE` for no term, `MISSING` for one in no quad). */
interface LastId {
  term: Term.Term | undefined;
  id: number;
}

/** @internal */
export class QuadIndex {
  /** The distinct quads, in the order first given. */
  readonly quads: ReadonlyArray<Term.Quad>;
  private readonly ids = new TermIds();
  private readonly columns: Columns;
  private readonly orderings: [
    Ordering | undefined,
    Ordering | undefined,
    Ordering | undefined,
    Ordering | undefined,
  ] = [undefined, undefined, undefined, undefined];
  /**
   * The row last read from a match. A join looks up its terms next, and their numbers are known
   * without hashing them.
   */
  lastRead = NONE;
  /** The terms last looked up, by position: a join repeats its predicates and graph. */
  private readonly lastIds: readonly [LastId, LastId, LastId, LastId] = [
    { term: undefined, id: NONE },
    { term: undefined, id: NONE },
    { term: undefined, id: NONE },
    { term: undefined, id: NONE },
  ];
  private readonly distinct: [
    ReadonlyArray<number> | undefined,
    ReadonlyArray<number> | undefined,
    ReadonlyArray<number> | undefined,
    ReadonlyArray<number> | undefined,
  ] = [undefined, undefined, undefined, undefined];

  /** Indexes the distinct quads of `given` (the first of equal quads is kept). */
  constructor(given: ReadonlyArray<Term.Quad>) {
    const ids = this.ids;
    const count = given.length;
    const rows = new RowTable(count);
    // Statements arrive grouped, and parsers share their nodes
    const subjectId = rememberLast(ids);
    const predicateId = rememberLast(ids);
    const graphId = rememberLast(ids);
    let out: Array<Term.Quad> | undefined;
    for (let index = 0; index < count; index++) {
      const quad = given[index];
      if (quad === undefined) continue;
      const isNew = rows.add(
        subjectId(quad.subject),
        predicateId(quad.predicate),
        ids.add(quad.object),
        graphId(quad.graph),
      );
      if (isNew) out?.push(quad);
      // Copied only once a duplicate is found
      else out ??= given.slice(0, index);
    }
    this.quads = out ?? given;
    this.columns = rows.columns;
  }

  /** The row of a quad, or `NONE`. */
  rowOf(quad: Term.Quad): number {
    const found = this.find(quad);
    for (let index = found.low; index < found.high; index++) {
      const row = at(found.ordering, index);
      if (this.accepts(found, row)) return row;
    }
    return NONE;
  }

  /** The matches of a pattern. */
  find(pattern: GroundPattern): Matches {
    const subject = this.idOf(0, pattern.subject);
    const predicate = this.idOf(1, pattern.predicate);
    const object = this.idOf(2, pattern.object);
    const graph = this.idOf(3, pattern.graph);
    if (Math.min(subject, predicate, object, graph) === MISSING) return NO_MATCHES;
    const range = this.rangeOf(subject, predicate, object);
    if (graph === NONE || range.high === range.low) return matchesOf(range, NONE);
    const { rows, starts } = this.ordering(3);
    const low = at(starts, graph);
    const high = at(starts, graph + 1);
    // Every quad is in the graph
    if (high - low === this.quads.length) return matchesOf(range, NONE);
    if (high - low >= range.high - range.low) return matchesOf(range, graph);
    const exact = subject === NONE && predicate === NONE && object === NONE;
    return { ordering: rows, low, high, subject, predicate, object, graph: NONE, exact };
  }

  private idOf(position: Position, term?: Term.Term): number {
    if (term === undefined) return NONE;
    const last = this.lastIds[position];
    if (last.term !== term) {
      last.id = this.lookup(term);
      last.term = term;
    }
    return last.id;
  }

  private lookup(term: Term.Term): number {
    const [subjects, , objects] = this.columns;
    const quad = this.quads[this.lastRead];
    if (quad?.subject === term) return at(subjects, this.lastRead);
    if (quad?.object === term) return at(objects, this.lastRead);
    const id = this.ids.get(term);
    return id === NONE ? MISSING : id;
  }

  /** The rows with the given subject, predicate and object, `NONE` being any. */
  private rangeOf(subject: number, predicate: number, object: number): Range {
    const given = [subject, predicate, object];
    const position = orderingFor(subject, predicate, object);
    const { rows, starts } = this.ordering(position);
    let low = 0;
    let high = rows.length;
    for (const by of SORTED_BY[position]) {
      const id = given[by] ?? NONE;
      if (id === NONE) break;
      if (by === position) {
        low = at(starts, id);
        high = at(starts, id + 1);
      } else {
        const column = this.columns[by];
        low = lowerBound(rows, column, low, high, id);
        high = lowerBound(rows, column, low, high, id + 1);
      }
    }
    return { ordering: rows, low, high };
  }

  /** Whether a row passes the checks its matches leave to make. */
  accepts(matches: Matches, row: number): boolean {
    if (matches.exact) return true;
    const [subjects, predicates, objects, graphs] = this.columns;
    return (
      (matches.graph === NONE || graphs[row] === matches.graph) &&
      (matches.subject === NONE || subjects[row] === matches.subject) &&
      (matches.object === NONE || objects[row] === matches.object) &&
      (matches.predicate === NONE || predicates[row] === matches.predicate)
    );
  }

  /**
   * For each distinct term at a position, in order of first appearance, the
   * first of its rows that `live` accepts, if any.
   */
  representatives(position: Position, live: (row: number) => boolean): ReadonlyArray<number> {
    const { rows, starts } = this.ordering(position);
    const out: Array<number> = [];
    for (const id of this.distinctAt(position)) {
      const end = at(starts, id + 1);
      for (let index = at(starts, id); index < end; index++) {
        const row = at(rows, index);
        if (live(row)) {
          out.push(row);
          break;
        }
      }
    }
    return out;
  }

  private distinctAt(position: Position): ReadonlyArray<number> {
    const known = this.distinct[position];
    if (known !== undefined) return known;
    const column = this.columns[position];
    const seen = new Uint8Array(this.ids.size);
    const out: Array<number> = [];
    for (let row = 0; row < column.length; row++) {
      const id = at(column, row);
      if (seen[id] === 0) {
        seen[id] = 1;
        out.push(id);
      }
    }
    this.distinct[position] = out;
    return out;
  }

  /** The ordering that starts with `position`, built on first use. */
  private ordering(position: Position): Ordering {
    const known = this.orderings[position];
    if (known !== undefined) return known;
    let rows = new Int32Array(this.quads.length);
    for (let row = 0; row < rows.length; row++) rows[row] = row;
    let starts = new Int32Array(0);
    // A stable sort by each position in turn, least significant first
    for (const by of SORTED_BY[position].toReversed()) {
      const column = this.columns[by];
      starts = startsOf(column, this.ids.size);
      const next = starts.slice();
      const sorted = new Int32Array(rows.length);
      for (let index = 0; index < rows.length; index++) {
        const row = at(rows, index);
        const id = at(column, row);
        const target = at(next, id);
        sorted[target] = row;
        next[id] = target + 1;
      }
      rows = sorted;
    }
    const built = { rows, starts };
    this.orderings[position] = built;
    return built;
  }
}

/** The positions each ordering is sorted by, most significant first. */
const SORTED_BY: readonly [
  readonly [0, 1, 2],
  readonly [1, 2, 0],
  readonly [2, 0, 1],
  readonly [3],
] = [[0, 1, 2], [1, 2, 0], [2, 0, 1], [3]];

/** The ordering that sorts every given position first. */
const orderingFor = (subject: number, predicate: number, object: number): 0 | 1 | 2 => {
  if (subject !== NONE) return predicate === NONE && object !== NONE ? 2 : 0;
  if (predicate !== NONE) return 1;
  return object === NONE ? 0 : 2;
};

/** The matches of a range, all of them unless there is a graph to check. */
const matchesOf = ({ ordering, low, high }: Range, graph: number): Matches => ({
  ordering,
  low,
  high,
  subject: NONE,
  predicate: NONE,
  object: NONE,
  graph,
  exact: graph === NONE,
});

const NO_MATCHES: Matches = matchesOf({ ordering: new Int32Array(0), low: 0, high: 0 }, NONE);

/** How many rows of `column` have a smaller number than each of `count` terms, and in all. */
const startsOf = (column: Int32Array, count: number): Int32Array<ArrayBuffer> => {
  const starts = new Int32Array(count + 1);
  for (let row = 0; row < column.length; row++) {
    const id = at(column, row) + 1;
    starts[id] = at(starts, id) + 1;
  }
  for (let id = 1; id <= count; id++) starts[id] = at(starts, id) + at(starts, id - 1);
  return starts;
};

/** The first index from `low` to `high` whose row has at least `id` in `column`. */
const lowerBound = (
  ordering: Int32Array,
  column: Int32Array,
  low: number,
  high: number,
  id: number,
): number => {
  let from = low;
  let to = high;
  while (from < to) {
    const middle = (from + to) >>> 1;
    if (at(column, at(ordering, middle)) < id) from = middle + 1;
    else to = middle;
  }
  return from;
};

/** A hash of a row's term numbers (multiply-rotate steps and MurmurHash3's finish). */
const hashRow = (subject: number, predicate: number, object: number, graph: number): number => {
  let hash = Math.imul(subject, 0x9e3779b1) ^ predicate;
  hash = Math.imul((hash << 5) | (hash >>> 27), 0x9e3779b1) ^ object;
  hash = Math.imul((hash << 5) | (hash >>> 27), 0x9e3779b1) ^ graph;
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return hash ^ (hash >>> 16);
};

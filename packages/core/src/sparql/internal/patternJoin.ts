/**
 * Joins the triple patterns of a basic graph pattern over a snapshot of a store, without a
 * stream or a map per solution.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Term from '../../Term.ts';
import type * as Ast from '../Ast.ts';
import { Bindings } from '../Bindings.ts';
import type * as Store from '../Store.ts';
import { joinSnapshot } from './patterns.ts';
import { namesOf, NO_NAMES, Row, termsOf } from './row.ts';

/** How many quads are read from a snapshot before other fibers get a turn. */
const READS = 20_000;

/**
 * Takes the place of a solution when much was read without finding one, so that whoever reads the
 * solutions can let other fibers run.
 */
export const PAUSE: Bindings = new Bindings(new Row(NO_NAMES, []));

/** One consistent state of a store, and how much of it was read since the last pause. */
export class Snapshot {
  readonly match: (pattern: Store.QuadPattern) => Iterable<Term.Quad>;
  private reads = 0;

  constructor(match: (pattern: Store.QuadPattern) => Iterable<Term.Quad>) {
    this.match = match;
  }

  /** Counts a quad read. */
  read(): void {
    this.reads++;
  }

  get isPauseDue(): boolean {
    return this.reads >= READS;
  }

  paused(): void {
    this.reads = 0;
  }
}

/** What a position of a triple pattern asks of a quad. */
type Position =
  /** A term, or a variable an earlier pattern binds: part of the lookup. */
  | { readonly kind: 'term'; readonly term: Term.GroundTerm }
  | { readonly kind: 'bound'; readonly slot: number }
  /** A variable this is the first to bind. */
  | { readonly kind: 'free'; readonly slot: number }
  /** A variable that occurs twice in this pattern. */
  | { readonly kind: 'same'; readonly slot: number };

interface Step {
  readonly subject: Position;
  readonly predicate: Position;
  readonly object: Position;
}

/** How to join the patterns from solutions that bind the variables `from`. */
interface Plan {
  readonly from: ReadonlyArray<string>;
  readonly names: ReadonlyArray<string>;
  readonly steps: ReadonlyArray<Step>;
}

type PatternTerm = Ast.TermPattern | Term.Variable | Term.NamedNode;

const isGround = (term: PatternTerm): boolean =>
  Term.isTriple(term)
    ? isGround(term.subject) && isGround(term.predicate) && isGround(term.object)
    : !Term.isVariable(term);

const planOf = (patterns: ReadonlyArray<Ast.TriplePattern>, from: ReadonlyArray<string>): Plan => {
  const names = from.slice();
  const steps = patterns.map((pattern): Step => {
    const before = names.length;
    const position = (term: PatternTerm): Position => {
      if (!Term.isVariable(term)) return { kind: 'term', term };
      const slot = names.indexOf(term.value);
      if (slot < 0) return { kind: 'free', slot: names.push(term.value) - 1 };
      return { kind: slot < before ? 'bound' : 'same', slot };
    };
    return {
      subject: position(pattern.subject),
      predicate: position(pattern.predicate),
      object: position(pattern.object),
    };
  });
  return { from, names, steps };
};

/** The solutions of a plan from one solution, enumerated lazily and depth first. */
class Joined implements Iterator<Bindings>, Iterable<Bindings> {
  /** The quads left to try for each pattern down to the one being joined. */
  private readonly open: Array<Iterator<Term.Quad>> = [];
  private depth = 0;
  private readonly snapshot: Snapshot;
  private readonly graph: Term.Graph;
  private readonly plan: Plan;
  /** The terms by slot. Those a pattern binds are replaced by each quad it tries. */
  private readonly terms: Array<Term.GroundTerm>;

  constructor(snapshot: Snapshot, graph: Term.Graph, plan: Plan, terms: Array<Term.GroundTerm>) {
    this.snapshot = snapshot;
    this.graph = graph;
    this.plan = plan;
    this.terms = terms;
    this.start();
  }

  [Symbol.iterator](): Iterator<Bindings> {
    return this;
  }

  next(): IteratorResult<Bindings> {
    for (;;) {
      const step = this.plan.steps[this.depth];
      const quads = this.open[this.depth];
      if (step === undefined || quads === undefined) return { done: true, value: undefined };
      const quad = quads.next();
      if (quad.done === true) {
        this.depth--;
        continue;
      }
      this.snapshot.read();
      if (!this.bind(step, quad.value)) {
        if (this.snapshot.isPauseDue) return { done: false, value: PAUSE };
        continue;
      }
      if (this.depth === this.plan.steps.length - 1) {
        return { done: false, value: new Bindings(new Row(this.plan.names, this.terms.slice())) };
      }
      this.depth++;
      this.start();
    }
  }

  /** Looks up the quads of the pattern at `depth`. */
  private start(): void {
    const step = this.plan.steps[this.depth];
    if (step === undefined) return;
    const quads = this.snapshot.match({
      subject: this.known(step.subject),
      predicate: this.known(step.predicate),
      object: this.known(step.object),
      graph: this.graph,
    });
    this.open[this.depth] = quads[Symbol.iterator]();
  }

  private known(position: Position): Term.GroundTerm | undefined {
    if (position.kind === 'term') return position.term;
    return position.kind === 'bound' ? this.terms[position.slot] : undefined;
  }

  private bind(step: Step, quad: Term.Quad): boolean {
    return (
      this.accept(step.subject, quad.subject) &&
      this.accept(step.predicate, quad.predicate) &&
      this.accept(step.object, quad.object)
    );
  }

  private accept(position: Position, term: Term.GroundTerm): boolean {
    if (position.kind === 'free') this.terms[position.slot] = term;
    else if (position.kind === 'same') return this.terms[position.slot]?.key === term.key;
    return true;
  }
}

/**
 * A basic graph pattern over one graph, to join from many solutions: how to do it is worked out
 * once for solutions that bind the same variables.
 */
export class PatternJoin {
  private plan: Plan = { from: NO_NAMES, names: NO_NAMES, steps: [] };
  private readonly patterns: Array.NonEmptyReadonlyArray<Ast.TriplePattern>;
  private readonly graph: Term.Graph;
  /** Whether no triple term has a variable in it. */
  private readonly isFlat: boolean;

  constructor(patterns: Array.NonEmptyReadonlyArray<Ast.TriplePattern>, graph: Term.Graph) {
    this.patterns = patterns;
    this.graph = graph;
    this.isFlat = patterns.every(({ subject, predicate, object }) =>
      [subject, predicate, object].every((term) => !Term.isTriple(term) || isGround(term)),
    );
  }

  /** The solutions that extend `initial`. */
  solutions(snapshot: Snapshot, initial: Bindings): Iterable<Bindings> {
    if (!this.isFlat) return joinSnapshot(snapshot.match, this.graph, this.patterns, initial);
    const from = namesOf(initial.map);
    if (this.plan.from !== from) this.plan = planOf(this.patterns, from);
    return new Joined(snapshot, this.graph, this.plan, termsOf(initial.map).slice());
  }
}

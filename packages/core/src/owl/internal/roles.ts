/**
 * The role box: which property relates everything another does, and automata
 * for the properties that chains imply.
 *
 * A role is a number, its inverse the number with the last bit flipped. Data
 * properties are roles too; their inverses are used only internally.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Predicate from 'effect/Predicate';

/**
 * That following the roles of `chain` in turn implies `sup`.
 *
 * @internal
 */
export interface Inclusion {
  readonly chain: ReadonlyArray<number>;
  readonly sup: number;
}

/**
 * What the automaton does in a state: moves to `to` over an edge of `role`.
 *
 * @internal
 */
export interface Move {
  readonly role: number;
  readonly to: number;
}

/**
 * The words of roles that imply a role, as an automaton starting in state 0.
 *
 * @internal
 */
export interface Automaton {
  readonly role: number;
  readonly moves: ReadonlyArray<ReadonlyArray<Move>>;
  readonly final: ReadonlyArray<boolean>;
}

/**
 * @internal
 */
export interface RoleBox {
  /** The role that stands for a role and all equivalent to it. */
  readonly representative: (role: number) => number;
  readonly inverse: (role: number) => number;
  /** Every role that relates all that a role does, itself included. */
  readonly supers: (role: number) => ReadonlyArray<number>;
  /** Whether no chain implies the role, so that its edges are all there is to it. */
  readonly isSimple: (role: number) => boolean;
  /** The automaton of a role, or a description of why it has none. */
  readonly automaton: (role: number) => Automaton | string;
}

/** Automata grow with the nesting of chains; beyond this one is refused. */
const MAX_STATES = 5000;

const NO_MOVES: ReadonlyArray<Move> = [];

/** An automaton under construction. `role` -1 moves without an edge. */
class Builder {
  readonly moves: Array<Array<Move>> = [];
  state(): number {
    this.moves.push([]);
    return this.moves.length - 1;
  }
  connect(from: number, role: number, to: number): void {
    this.moves[from]?.push({ role, to });
  }
  /** Copies an automaton between two states. */
  embed(from: number, automaton: Automaton, to: number): void {
    const at = automaton.moves.map(() => this.state());
    automaton.moves.forEach((moves, state) => {
      moves.forEach((move) => this.connect(at[state] ?? 0, move.role, at[move.to] ?? 0));
      if (automaton.final[state] === true) this.connect(at[state] ?? 0, -1, to);
    });
    this.connect(from, -1, at[0] ?? 0);
  }
  /** The automaton from `start` to `end`, without the moves over no edge. */
  finish(role: number, start: number, end: number): Automaton {
    const closures = this.moves.map((_, state) => {
      const seen = new Set([state]);
      seen.forEach((reached) =>
        this.moves[reached]?.forEach((move) => {
          if (move.role < 0) seen.add(move.to);
        }),
      );
      return [...seen];
    });
    const numbers = new Map([[start, 0]]);
    const moves: Array<ReadonlyArray<Move>> = [];
    const final: Array<boolean> = [];
    numbers.forEach((_, state) => {
      const closure = closures[state] ?? [];
      final.push(closure.includes(end));
      moves.push(
        Array.dedupeWith(
          closure
            .flatMap((reached) => this.moves[reached] ?? NO_MOVES)
            .filter((move) => move.role >= 0)
            .map((move) => {
              const to = numbers.get(move.to) ?? numbers.size;
              numbers.set(move.to, to);
              return { role: move.role, to };
            }),
          (left, right) => left.role === right.role && left.to === right.to,
        ),
      );
    });
    return { role, moves, final };
  }
}

/**
 * Builds the role box of `count` roles.
 *
 * @internal
 */
export const make = (count: number, inclusions: ReadonlyArray<Inclusion>): RoleBox => {
  const direct = Array.makeBy(count, () => new Set<number>());
  const chains: Array<Inclusion> = [];
  inclusions.forEach(({ chain, sup }) => {
    const [first, second] = chain;
    if (first !== undefined && second === undefined) {
      direct[first]?.add(sup);
      direct[first ^ 1]?.add(sup ^ 1);
    } else chains.push({ chain, sup });
  });
  const reach = direct.map((_, role) => {
    const seen = new Set([role]);
    seen.forEach((reached) => direct[reached]?.forEach((next) => seen.add(next)));
    return seen;
  });
  // Of equivalent roles the least stands for all, so that inverses stay in step.
  const representatives = reach.map((above, role) =>
    [...above].reduce(
      (least, other) => (other < least && reach[other]?.has(role) === true ? other : least),
      role,
    ),
  );
  const representative = (role: number): number => representatives[role] ?? role;
  const inverse = (role: number): number => representative(role ^ 1);
  const supers = reach.map((above) => Array.dedupe([...above].map(representative)));

  const words = new Map<number, Array<ReadonlyArray<number>>>();
  const addWord = (role: number, word: ReadonlyArray<number>): void => {
    const known = words.get(role);
    if (known === undefined) words.set(role, [word]);
    else known.push(word);
  };
  chains.forEach(({ chain, sup }) => {
    const word = chain.map(representative);
    addWord(representative(sup), word);
    addWord(inverse(sup), Array.reverse(word).map(inverse));
  });
  const complex = new Set<number>();
  words.forEach((_, role) => supers[role]?.forEach((sup) => complex.add(sup)));
  direct.forEach((sups, sub) => {
    const role = representative(sub);
    if (!complex.has(role)) return;
    sups.forEach((sup) => {
      if (representative(sup) !== role) addWord(representative(sup), [role]);
    });
  });

  const automata = new Map<number, Automaton | string>();
  const build = (role: number): Automaton | string => {
    const known = automata.get(role);
    if (known !== undefined) return known;
    // Found again while it is being built, the role depends on itself.
    automata.set(role, 'The property chains define a property in terms of itself');
    const builder = new Builder();
    const start = builder.state();
    const end = builder.state();
    builder.connect(start, role, end);
    let problem = '';
    const embed = (from: number, letter: number, to: number): void => {
      if (!complex.has(letter)) {
        builder.connect(from, letter, to);
        return;
      }
      const inner = build(letter);
      if (Predicate.isString(inner)) problem = inner;
      else builder.embed(from, inner, to);
    };
    const path = (from: number, word: ReadonlyArray<number>, to: number): void => {
      const last = word.reduce((at, letter) => {
        const next = builder.state();
        embed(at, letter, next);
        return next;
      }, from);
      builder.connect(last, -1, to);
    };
    const addPath = (word: ReadonlyArray<number>): void => {
      const startsWith = word[0] === role;
      const endsWith = word[word.length - 1] === role;
      if (word.length === 1 && startsWith) return;
      if (word.length === 2 && startsWith && endsWith) builder.connect(end, -1, start);
      else if (startsWith) path(end, word.slice(1), end);
      else if (endsWith) path(start, word.slice(0, -1), start);
      else path(start, word, end);
    };
    for (const word of words.get(role) ?? []) {
      if (builder.moves.length > MAX_STATES) problem = 'The property chains nest too deeply';
      if (problem !== '') break;
      addPath(word);
    }
    const result = problem === '' ? builder.finish(role, start, end) : problem;
    automata.set(role, result);
    return result;
  };

  return {
    representative,
    inverse,
    supers: (role) => supers[role] ?? [role],
    isSimple: (role) => !complex.has(role),
    automaton: (role) =>
      complex.has(role)
        ? build(role)
        : { role, moves: [[{ role, to: 1 }], NO_MOVES], final: [false, true] },
  };
};

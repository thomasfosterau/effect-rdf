/**
 * The SQL of `+`, `*` and `?` property paths: a recursive query over quad ids.
 * A step of the path is a chain of hops, each of which follows one quad.
 */
import * as Array from 'effect/Array';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import type * as Term from '../../../Term.ts';
import type * as Ast from '../../Ast.ts';

/** Quads followed from subject to object, or back, with a property in (or outside) `iris`. */
interface Direction {
  readonly back: boolean;
  readonly negated: boolean;
  readonly iris: ReadonlyArray<Term.NamedNode>;
}

/** The ways to follow one quad. */
type Hop = Array.NonEmptyReadonlyArray<Direction>;

/** A chain of hops, whose first is taken from the start. */
export type Hops = Array.NonEmptyReadonlyArray<Hop>;

/** What the SQL of a path needs from the compiler. */
export interface Names {
  readonly quads: string;
  readonly alias: (prefix: string) => string;
  readonly idOf: (term: Term.GroundTerm) => number;
  /** The conditions that the quad `alias` is in the active graph. */
  readonly inGraph: (alias: string) => ReadonlyArray<string>;
}

/** A path as a chain of hops, if it is one (read from its end to its start with `back`). */
export const hops = (path: Ast.Path, back: boolean): Option.Option<Hops> =>
  Match.value(path).pipe(
    Match.tag('PathLink', (link) =>
      Option.some<Hops>([[{ back, negated: false, iris: [link.iri] }]]),
    ),
    Match.tag('PathInverse', (inverse) => hops(inverse.path, !back)),
    Match.tag('PathSequence', (sequence) =>
      Option.flatMap(Option.all(sequence.paths.map((part) => hops(part, back))), (parts) => {
        const chain = (back ? parts.toReversed() : parts).flat();
        return Array.isReadonlyArrayNonEmpty(chain) ? Option.some(chain) : Option.none();
      }),
    ),
    Match.tag('PathAlternative', (alternative) =>
      Option.flatMap(Option.all(alternative.paths.map((part) => hops(part, back))), (parts) => {
        const directions = parts.flatMap((part) => part[0]);
        return parts.every((part) => part.length === 1) && Array.isReadonlyArrayNonEmpty(directions)
          ? Option.some<Hops>([directions])
          : Option.none();
      }),
    ),
    Match.tag('PathNegated', (negated) => {
      const ahead: Direction = { back, negated: true, iris: negated.iris };
      const behind: Direction = { back: !back, negated: true, iris: negated.inverse };
      return Option.some<Hops>([
        Array.isReadonlyArrayEmpty(negated.inverse)
          ? [ahead]
          : Array.isReadonlyArrayEmpty(negated.iris)
            ? [behind]
            : [ahead, behind],
      ]);
    }),
    Match.orElse(() => Option.none()),
  );

/** Where a direction leaves and reaches the quad `alias`. */
const ends = (direction: Direction, alias: string) =>
  direction.back
    ? { from: `${alias}.o`, to: `${alias}.s` }
    : { from: `${alias}.s`, to: `${alias}.o` };

const propertyIs = (direction: Direction, alias: string, names: Names): ReadonlyArray<string> =>
  Array.isReadonlyArrayEmpty(direction.iris)
    ? []
    : [
        `${alias}.p ${direction.negated ? 'NOT ' : ''}IN (${direction.iris.map(names.idOf).join(', ')})`,
      ];

/** The quads a chain of hops follows: their tables, conditions, and the node it ends at. */
interface Chain {
  readonly tables: ReadonlyArray<string>;
  readonly where: ReadonlyArray<string>;
  readonly end: string;
}

const follow = (from: string, chain: ReadonlyArray<Hop>, names: Names): Chain =>
  Array.reduce(chain, { tables: [], where: [], end: from }, (before: Chain, hop): Chain => {
    const alias = names.alias('p');
    const ways = hop.map((direction) =>
      [
        `${ends(direction, alias).from} = ${before.end}`,
        ...propertyIs(direction, alias, names),
      ].join(' AND '),
    );
    const [only, ...others] = hop;
    return {
      tables: [...before.tables, `${names.quads} ${alias}`],
      where: [
        ...before.where,
        ...(Array.isReadonlyArrayEmpty(others)
          ? ways
          : [`(${ways.map((way) => `(${way})`).join(' OR ')})`]),
        ...names.inGraph(alias),
      ],
      // A quad that leaves and reaches the same node ends there either way.
      end: Array.isReadonlyArrayEmpty(others)
        ? ends(only, alias).to
        : `CASE WHEN ${alias}.s = ${before.end} THEN ${alias}.o ELSE ${alias}.s END`,
    };
  });

/** `CROSS JOIN` makes SQLite read the tables in this order. */
const select = (columns: ReadonlyArray<string>, { tables, where }: Omit<Chain, 'end'>): string =>
  `SELECT ${columns.join(', ')} FROM ${tables.join(' CROSS JOIN ')}${Array.isReadonlyArrayEmpty(where) ? '' : ` WHERE ${where.join(' AND ')}`}`;

/** The pairs of nodes one step joins, as one query for each direction of its first hop. */
const pairs = (step: Hops, names: Names): ReadonlyArray<string> => {
  const [first, ...rest] = step;
  return first.map((direction) => {
    const alias = names.alias('p');
    const { from, to } = ends(direction, alias);
    const chain = follow(to, rest, names);
    return select([`${from} AS a`, `${chain.end} AS n`], {
      tables: [`${names.quads} ${alias}`, ...chain.tables],
      where: [...propertyIs(direction, alias, names), ...names.inGraph(alias), ...chain.where],
    });
  });
};

/** How often a step may be taken. */
export interface Repeat {
  readonly zero: boolean;
  readonly many: boolean;
}

const repeated = (
  columns: string,
  seeds: ReadonlyArray<string>,
  next: (table: string) => string,
  many: boolean,
  names: Names,
): string => {
  const seed = seeds.join(' UNION ');
  if (!many) return `(${seed})`;
  const table = names.alias('r');
  return `(WITH RECURSIVE ${table}(${columns}) AS (${seed} UNION ${next(table)}) SELECT ${columns} FROM ${table})`;
};

/** The distinct nodes (column `n`) that repeating `step` reaches from the id `start`. */
export const reached = (start: string, step: Hops, repeat: Repeat, names: Names): string => {
  const once = (from: string, tables: ReadonlyArray<string>) => {
    const chain = follow(from, step, names);
    return select([`${chain.end} AS n`], { ...chain, tables: [...tables, ...chain.tables] });
  };
  const zero = `SELECT ${start} AS n`;
  const seeds = repeat.zero ? (repeat.many ? [zero] : [zero, once(start, [])]) : [once(start, [])];
  return repeated('n', seeds, (table) => once(`${table}.n`, [table]), repeat.many, names);
};

/** The distinct pairs of nodes (columns `a` and `n`) that repeating `step` joins. */
export const closure = (step: Hops, repeat: Repeat, names: Names): string => {
  const node = (column: string) => {
    const alias = names.alias('p');
    return select([`${alias}.${column} AS a`, `${alias}.${column} AS n`], {
      tables: [`${names.quads} ${alias}`],
      where: names.inGraph(alias),
    });
  };
  const zero = [node('s'), node('o')];
  const one = pairs(step, names);
  const seeds = repeat.zero ? (repeat.many ? zero : [...zero, ...one]) : one;
  const next = (table: string) => {
    const chain = follow(`${table}.n`, step, names);
    return select([`${table}.a`, chain.end], { ...chain, tables: [table, ...chain.tables] });
  };
  return repeated('a, n', seeds, next, repeat.many, names);
};

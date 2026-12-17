import { assert, describe, expect, it } from '@effect/vitest';
import * as Equal from 'effect/Equal';
import * as Option from 'effect/Option';
import { Dataset, Namespace, Term, Vocab } from '../src/index.ts';

const ex = Namespace.make('http://example.org/');
const { rdf } = Vocab;

describe('Dataset', () => {
  const a = Term.quad(ex('a'), ex('p'), ex('b'));
  const b = Term.quad(ex('a'), ex('q'), Term.literal('x'), ex('g'));
  const c = Term.quad(ex('c'), ex('p'), ex('b'));

  it('adds, removes and deduplicates', () => {
    const ds = Dataset.make(a, b, a);
    expect(ds.size).toBe(2);
    expect(Dataset.has(ds, b)).toBe(true);
    const removed = Dataset.remove(ds, b);
    expect(removed.size).toBe(1);
    expect(ds.size).toBe(2);
    expect(Dataset.has(removed, b)).toBe(false);
  });

  it('matches patterns using indexes', () => {
    const ds = Dataset.make(a, b, c);
    expect(Dataset.match(ds, { subject: ex('a') })).toHaveLength(2);
    expect(Dataset.match(ds, { predicate: ex('p'), object: ex('b') })).toHaveLength(2);
    expect(Dataset.match(ds, { graph: ex('g') })).toEqual([b]);
    expect(Dataset.match(ds, { graph: Term.defaultGraph })).toHaveLength(2);
    expect(Dataset.match(ds, { subject: Term.variable('s'), predicate: ex('q') })).toEqual([b]);
    expect(Dataset.match(ds, { subject: ex('zzz') })).toEqual([]);
  });

  it('keeps built indexes up to date across later updates', () => {
    const ds = Dataset.make(a, b);
    // The first match builds the indexes; the updates below then maintain them in place
    expect(Dataset.match(ds, { subject: ex('a') })).toHaveLength(2);
    const added = Dataset.add(ds, c);
    expect(Dataset.match(added, { predicate: ex('p') })).toHaveLength(2);
    expect(Dataset.match(ds, { predicate: ex('p') })).toHaveLength(1);
    const removed = Dataset.mutate(added, (builder) => builder.remove(a).remove(c).add(a));
    expect(Dataset.match(removed, { object: ex('b') })).toEqual([a]);
    expect(Dataset.subjects(Dataset.remove(removed, b))).toEqual([ex('a')]);
    expect(Dataset.match(Dataset.remove(added, c), { subject: ex('c') })).toEqual([]);
    expect(Dataset.graphs(Dataset.remove(added, b))).toEqual([Term.defaultGraph]);
  });

  it('builds indexes on the first match of an unmatched dataset', () => {
    const ds = Dataset.mutate(Dataset.make(a, b, c), (builder) => builder.remove(c).add(c).add(c));
    expect(ds.size).toBe(3);
    expect(Dataset.match(ds, { subject: ex('c'), object: ex('b') })).toEqual([c]);
    expect(Dataset.match(ds, { graph: ex('g') })).toEqual([b]);
  });

  it('builds a dataset made from quads on first use, iterating them in order', () => {
    const eager = Dataset.mutate(Dataset.empty, (builder) => builder.addAll([a, b, c, a]));
    const fresh = () => Dataset.fromIterable([a, b, c, a]);
    expect(fresh().size).toBe(3);
    // The distinct quads in the order given, before and after the quad set is built
    expect(Array.from(fresh())).toEqual([a, b, c]);
    const used = fresh();
    expect(Dataset.has(used, c)).toBe(true);
    expect(Array.from(used)).toEqual([a, b, c]);
    expect(Equal.equals(fresh(), eager)).toBe(true);
    expect(Equal.equals(eager, fresh())).toBe(true);
    expect(Dataset.has(fresh(), b)).toBe(true);
    expect(Dataset.match(fresh(), { predicate: ex('p') })).toHaveLength(2);
    expect(Dataset.add(fresh(), Term.quad(ex('d'), ex('p'), ex('b'))).size).toBe(4);
    expect(Dataset.toSortedArray(fresh())).toEqual(Dataset.toSortedArray(eager));
    expect(fresh().toJSON()).toMatchObject({ size: 3 });
    // The given array is copied, so changing it later does not change the dataset
    const input: Array<Term.Quad> = [a, b];
    const later = Dataset.fromIterable(input);
    input.push(c);
    expect(later.size).toBe(2);
  });

  it('has value equality', () => {
    expect(Equal.equals(Dataset.make(a, b), Dataset.make(b, a))).toBe(true);
    expect(Equal.equals(Dataset.make(a, b), Dataset.make(a))).toBe(false);
  });

  it('set operations', () => {
    const x = Dataset.make(a, b);
    const y = Dataset.make(b, c);
    expect(Dataset.union(x, y).size).toBe(3);
    expect(Dataset.toArray(Dataset.intersection(x, y))).toEqual([b]);
    expect(Dataset.toArray(Dataset.difference(x, y))).toEqual([a]);
  });

  it('reads RDF lists', () => {
    const l1 = Term.blankNode('l1');
    const l2 = Term.blankNode('l2');
    const ds = Dataset.make(
      Term.quad(l1, rdf.first, Term.literal('1')),
      Term.quad(l1, rdf.rest, l2),
      Term.quad(l2, rdf.first, Term.literal('2')),
      Term.quad(l2, rdf.rest, rdf.nil),
    );
    const list = Dataset.list(ds, l1);
    assert(Option.isSome(list));
    expect(list.value.map((t) => t.key)).toEqual(['"1"', '"2"']);
    expect(Dataset.toNQuads(ds).split('\n')).toHaveLength(5);
  });

  it('distinct terms', () => {
    const ds = Dataset.make(a, b, c);
    expect(Dataset.subjects(ds)).toHaveLength(2);
    expect(Dataset.graphs(ds)).toHaveLength(2);
    expect(Dataset.objectsOf(ds, ex('a'), ex('p'))).toEqual([ex('b')]);
  });
});

const brute = (ds: Dataset.Dataset, p: Dataset.Pattern) =>
  Array.from(ds).filter(
    (q) =>
      (p.subject === undefined || q.subject.key === p.subject.key) &&
      (p.predicate === undefined || q.predicate.key === p.predicate.key) &&
      (p.object === undefined || q.object.key === p.object.key) &&
      (p.graph === undefined || q.graph.key === p.graph.key),
  ).length;

describe('Dataset.match and count', () => {
  const g = ex('g');
  const defaultOnly = Dataset.make(
    Term.quad(ex('a'), ex('p'), ex('b')),
    Term.quad(ex('a'), ex('q'), ex('c')),
    Term.quad(ex('b'), ex('p'), ex('c')),
  );
  const mixed = Dataset.add(defaultOnly, Term.quad(ex('a'), ex('p'), ex('b'), g));
  const patterns: ReadonlyArray<Dataset.Pattern> = [
    {},
    { graph: Term.defaultGraph },
    { graph: g },
    { predicate: ex('p'), graph: Term.defaultGraph },
    { subject: ex('a'), predicate: ex('p') },
    { subject: ex('a'), predicate: ex('p'), object: ex('b'), graph: g },
    { subject: ex('zzz') },
  ];

  it('agree with a scan, including checks every quad passes', () => {
    [defaultOnly, mixed].forEach((ds) =>
      patterns.forEach((p) => {
        expect(Dataset.count(ds, p)).toBe(brute(ds, p));
        expect(Dataset.match(ds, p)).toHaveLength(brute(ds, p));
      }),
    );
  });
});

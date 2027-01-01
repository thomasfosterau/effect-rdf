import { assert, describe, expect, it } from '@effect/vitest';
import * as Equal from 'effect/Equal';
import * as HashMap from 'effect/HashMap';
import * as HashSet from 'effect/HashSet';
import * as Option from 'effect/Option';
import { Dataset, Namespace, Term, Vocab } from '../src/index.ts';

const ex = Namespace.make('http://example.org/');
const { rdf } = Vocab;

describe('Dataset', () => {
  const firstQuad = Term.quad(ex('a'), ex('p'), ex('b'));
  const secondQuad = Term.quad(ex('a'), ex('q'), Term.literal('x'), ex('g'));
  const thirdQuad = Term.quad(ex('c'), ex('p'), ex('b'));

  it('adds, removes and deduplicates', () => {
    const ds = Dataset.make(firstQuad, secondQuad, firstQuad);
    expect(ds.size).toBe(2);
    expect(Dataset.has(ds, secondQuad)).toBe(true);
    const removed = Dataset.remove(ds, secondQuad);
    expect(removed.size).toBe(1);
    expect(ds.size).toBe(2);
    expect(Dataset.has(removed, secondQuad)).toBe(false);
  });

  it('matches patterns using indexes', () => {
    const ds = Dataset.make(firstQuad, secondQuad, thirdQuad);
    expect(Dataset.match(ds, { subject: ex('a') })).toHaveLength(2);
    expect(Dataset.match(ds, { predicate: ex('p'), object: ex('b') })).toHaveLength(2);
    expect(Dataset.match(ds, { graph: ex('g') })).toEqual([secondQuad]);
    expect(Dataset.match(ds, { graph: Term.defaultGraph })).toHaveLength(2);
    expect(Dataset.match(ds, { subject: Term.variable('s'), predicate: ex('q') })).toEqual([
      secondQuad,
    ]);
    expect(Dataset.match(ds, { subject: ex('zzz') })).toEqual([]);
  });

  it('keeps built indexes up to date across later updates', () => {
    const ds = Dataset.make(firstQuad, secondQuad);
    // The first match builds the indexes; the updates below then maintain them in place
    expect(Dataset.match(ds, { subject: ex('a') })).toHaveLength(2);
    const added = Dataset.add(ds, thirdQuad);
    expect(Dataset.match(added, { predicate: ex('p') })).toHaveLength(2);
    expect(Dataset.match(ds, { predicate: ex('p') })).toHaveLength(1);
    const removed = Dataset.mutate(added, (builder) =>
      builder.remove(firstQuad).remove(thirdQuad).add(firstQuad),
    );
    expect(Dataset.match(removed, { object: ex('b') })).toEqual([firstQuad]);
    expect(Dataset.subjects(Dataset.remove(removed, secondQuad))).toEqual([ex('a')]);
    expect(Dataset.match(Dataset.remove(added, thirdQuad), { subject: ex('c') })).toEqual([]);
    expect(Dataset.graphs(Dataset.remove(added, secondQuad))).toEqual([Term.defaultGraph]);
  });

  it('builds indexes on the first match of an unmatched dataset', () => {
    const ds = Dataset.mutate(Dataset.make(firstQuad, secondQuad, thirdQuad), (builder) =>
      builder.remove(thirdQuad).add(thirdQuad).add(thirdQuad),
    );
    expect(ds.size).toBe(3);
    expect(Dataset.match(ds, { subject: ex('c'), object: ex('b') })).toEqual([thirdQuad]);
    expect(Dataset.match(ds, { graph: ex('g') })).toEqual([secondQuad]);
  });

  it('builds a dataset made from quads on first use, iterating them in order', () => {
    const eager = Dataset.mutate(Dataset.empty, (builder) =>
      builder.addAll([firstQuad, secondQuad, thirdQuad, firstQuad]),
    );
    const fresh = () => Dataset.fromIterable([firstQuad, secondQuad, thirdQuad, firstQuad]);
    expect(fresh().size).toBe(3);
    // The distinct quads in the order given, before and after the quad set is built
    expect(Array.from(fresh())).toEqual([firstQuad, secondQuad, thirdQuad]);
    const used = fresh();
    expect(Dataset.has(used, thirdQuad)).toBe(true);
    expect(Array.from(used)).toEqual([firstQuad, secondQuad, thirdQuad]);
    expect(Equal.equals(fresh(), eager)).toBe(true);
    expect(Equal.equals(eager, fresh())).toBe(true);
    expect(Dataset.has(fresh(), secondQuad)).toBe(true);
    expect(Dataset.match(fresh(), { predicate: ex('p') })).toHaveLength(2);
    expect(Dataset.add(fresh(), Term.quad(ex('d'), ex('p'), ex('b'))).size).toBe(4);
    expect(Dataset.toSortedArray(fresh())).toEqual(Dataset.toSortedArray(eager));
    expect(fresh().toJSON()).toMatchObject({ size: 3 });
    // The given array is copied, so changing it later does not change the dataset
    const input: Array<Term.Quad> = [firstQuad, secondQuad];
    const later = Dataset.fromIterable(input);
    input.push(thirdQuad);
    expect(later.size).toBe(2);
  });

  it('has value equality', () => {
    expect(
      Equal.equals(Dataset.make(firstQuad, secondQuad), Dataset.make(secondQuad, firstQuad)),
    ).toBe(true);
    expect(Equal.equals(Dataset.make(firstQuad, secondQuad), Dataset.make(firstQuad))).toBe(false);
  });

  it('set operations', () => {
    const firstDataset = Dataset.make(firstQuad, secondQuad);
    const secondDataset = Dataset.make(secondQuad, thirdQuad);
    expect(Dataset.union(firstDataset, secondDataset).size).toBe(3);
    expect(Dataset.toArray(Dataset.intersection(firstDataset, secondDataset))).toEqual([
      secondQuad,
    ]);
    expect(Dataset.toArray(Dataset.difference(firstDataset, secondDataset))).toEqual([firstQuad]);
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
    expect(list.value.map((target) => target.key)).toEqual(['"1"', '"2"']);
    expect(Dataset.toNQuads(ds).split('\n')).toHaveLength(5);
  });

  it('distinct terms', () => {
    const ds = Dataset.make(firstQuad, secondQuad, thirdQuad);
    expect(Dataset.subjects(ds)).toHaveLength(2);
    expect(Dataset.graphs(ds)).toHaveLength(2);
    expect(Dataset.objectsOf(ds, ex('a'), ex('p'))).toEqual([ex('b')]);
  });
});

const brute = (ds: Dataset.Dataset, pattern: Dataset.Pattern) =>
  Array.from(ds).filter(
    (quad) =>
      (pattern.subject === undefined || quad.subject.key === pattern.subject.key) &&
      (pattern.predicate === undefined || quad.predicate.key === pattern.predicate.key) &&
      (pattern.object === undefined || quad.object.key === pattern.object.key) &&
      (pattern.graph === undefined || quad.graph.key === pattern.graph.key),
  ).length;

describe('Dataset.match and count', () => {
  const namedNode = ex('g');
  const defaultOnly = Dataset.make(
    Term.quad(ex('a'), ex('p'), ex('b')),
    Term.quad(ex('a'), ex('q'), ex('c')),
    Term.quad(ex('b'), ex('p'), ex('c')),
  );
  const mixed = Dataset.add(defaultOnly, Term.quad(ex('a'), ex('p'), ex('b'), namedNode));
  const patterns: ReadonlyArray<Dataset.Pattern> = [
    {},
    { graph: Term.defaultGraph },
    { graph: namedNode },
    { predicate: ex('p'), graph: Term.defaultGraph },
    { subject: ex('a'), predicate: ex('p') },
    { subject: ex('a'), predicate: ex('p'), object: ex('b'), graph: namedNode },
    { subject: ex('zzz') },
  ];

  it('agree with a scan, including checks every quad passes', () => {
    [defaultOnly, mixed].forEach((ds) =>
      patterns.forEach((pattern) => {
        expect(Dataset.count(ds, pattern)).toBe(brute(ds, pattern));
        expect(Dataset.match(ds, pattern)).toHaveLength(brute(ds, pattern));
      }),
    );
  });
});

const quadOf = (code: number) =>
  Term.quad(
    ex(`s${code % 23}`),
    ex(`p${code % 5}`),
    code % 3 === 0 ? Term.literal(`o${code % 17}`) : ex(`o${code % 17}`),
    code % 7 === 0 ? ex('g') : Term.defaultGraph,
  );

describe('a run of updates', () => {
  it('leaves each dataset with the quads a set would have', () => {
    let state = 1;
    const random = (bound: number) => {
      state = (state * 48271) % 2147483647;
      return state % bound;
    };
    let dataset = Dataset.fromIterable(Array.from({ length: 400 }, () => quadOf(random(3000))));
    let model = HashMap.fromIterable(Array.from(dataset, (quad) => [quad.key, quad] as const));
    const kept: Array<readonly [Dataset.Dataset, ReadonlyArray<string>]> = [];
    // Enough changes for the dataset to build its base again several times
    Array.from({ length: 60 }, () => random(60)).forEach((count) => {
      const changes = Array.from({ length: count }, () => quadOf(random(3000)));
      const adds = random(2) === 0;
      changes.forEach((quad) => {
        model = adds ? HashMap.set(model, quad.key, quad) : HashMap.remove(model, quad.key);
      });
      dataset = Dataset.mutate(dataset, (builder) => {
        changes.forEach((quad) => (adds ? builder.add(quad) : builder.remove(quad)));
        expect(builder.size()).toBe(HashMap.size(model));
      });
      const probe = quadOf(random(3000));
      const patterns: ReadonlyArray<Dataset.Pattern> = [
        { subject: probe.subject },
        { predicate: probe.predicate, object: probe.object },
        { subject: probe.subject, object: probe.object, graph: ex('g') },
        { predicate: probe.predicate, graph: Term.defaultGraph },
      ];
      patterns.forEach((pattern) => {
        const expected = brute(dataset, pattern);
        expect(Dataset.match(dataset, pattern)).toHaveLength(expected);
        expect(Dataset.count(dataset, pattern)).toBe(expected);
        expect(Dataset.estimate(dataset, pattern)).toBeGreaterThanOrEqual(expected);
      });
      expect(Dataset.has(dataset, probe)).toBe(HashMap.has(model, probe.key));
      expect(Dataset.subjects(dataset)).toHaveLength(
        HashSet.size(
          HashSet.fromIterable(Array.from(HashMap.values(model), (quad) => quad.subject.key)),
        ),
      );
      kept.push([dataset, Array.from(HashMap.keys(model)).toSorted()]);
    });
    kept.forEach(([each, keys]) => {
      expect(Array.from(each, (quad) => quad.key).toSorted()).toEqual(keys);
      expect(each.size).toBe(keys.length);
    });
  });
});

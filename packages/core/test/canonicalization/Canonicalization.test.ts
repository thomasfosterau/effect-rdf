import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as Option from 'effect/Option';
import { Dataset, Isomorphism, Term } from '@thomasfosterau/effect-rdf';
import { Canonicalization } from '../../src/canonicalization/index.ts';

const predicate = Term.namedNode('urn:p');
const node = (label: number | string) => Term.blankNode(`n${label}`);

const cycle = (length: number) =>
  Dataset.fromIterable(
    Array.from({ length }, (_, index) =>
      Term.quad(node(index), predicate, node((index + 1) % length)),
    ),
  );

/** A small deterministic generator, so that a failing seed can be rerun. */
const random = (seed: number) => {
  let state = seed;
  return (below: number): number => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 16) % below;
  };
};

/** A dataset of few terms, so that many of its blank nodes look alike. */
const symmetric = (seed: number) => {
  const next = random(seed);
  const graphs = [Term.defaultGraph, node(0), Term.namedNode('urn:g')];
  return Dataset.fromIterable(
    Array.from({ length: 3 + next(6) }, () =>
      Term.quad(
        node(next(5)),
        next(4) === 0 ? Term.namedNode('urn:q') : predicate,
        node(next(5)),
        graphs[next(8)] ?? Term.defaultGraph,
      ),
    ),
  );
};

const relabelled = (dataset: Dataset.Dataset) =>
  Dataset.fromIterable(
    Dataset.toArray(dataset)
      .map((quad) =>
        Term.mapTerms(quad, (term) =>
          Term.isBlankNode(term) ? node(9 - Number(term.value.slice(1))) : term,
        ),
      )
      .toReversed(),
  );

describe('Canonicalization', () => {
  it.effect('gives datasets the same document exactly when they are isomorphic', () =>
    Effect.gen(function* () {
      const datasets = Array.from({ length: 150 }, (_, seed) => symmetric(seed));
      const documents = yield* Effect.forEach(
        datasets,
        (dataset) =>
          Effect.gen(function* () {
            const { nquads, dataset: canonical } = yield* Canonicalization.canonicalize(dataset);
            const other = yield* Canonicalization.canonicalize(relabelled(dataset));
            expect(other.nquads).toBe(nquads);
            expect(Isomorphism.isomorphic(canonical, dataset)).toBe(true);

            return nquads;
          }),
        { concurrency: 1 },
      );
      const disagreements = datasets.flatMap((left, leftIndex) =>
        datasets.flatMap((right, rightIndex) =>
          (documents[leftIndex] === documents[rightIndex]) === Isomorphism.isomorphic(left, right)
            ? []
            : [[leftIndex, rightIndex]],
        ),
      );
      expect(disagreements).toEqual([]);
    }),
  );

  it.effect('sorts lines by code point, not UTF-16 code unit', () =>
    Effect.gen(function* () {
      const { nquads } = yield* Canonicalization.canonicalize(
        Dataset.make(
          Term.quad(predicate, predicate, Term.literal('\u{1F600}')),
          Term.quad(predicate, predicate, Term.literal('\uFF5E')),
        ),
      );
      expect(nquads).toBe('<urn:p> <urn:p> "\uFF5E" .\n<urn:p> <urn:p> "\u{1F600}" .\n');
    }),
  );

  it.effect('maps input labels that already look canonical', () =>
    Effect.gen(function* () {
      const { dataset, labels } = yield* Canonicalization.canonicalize(
        Dataset.make(
          Term.quad(Term.blankNode('c14n0'), predicate, Term.literal('x')),
          Term.quad(Term.blankNode('c14n1'), predicate, Term.blankNode('c14n0')),
        ),
      );
      expect(HashMap.size(labels)).toBe(2);
      expect(Array.from(HashMap.values(labels)).toSorted()).toEqual(['c14n0', 'c14n1']);
      expect(dataset.size).toBe(2);
    }),
  );

  it.effect('fails when the work limit is reached, and succeeds under a higher one', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(Canonicalization.canonicalize(cycle(20), { maxWork: 100 }));
      expect(error).toMatchObject({ _tag: 'CanonicalizationError', reason: 'WorkLimit' });
      const { labels } = yield* Canonicalization.canonicalize(cycle(20), { maxWork: 10_000 });
      expect(HashMap.size(labels)).toBe(20);
    }),
  );

  it.effect('hits the limit, not the stack, on a long chain of alike nodes', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Canonicalization.canonicalize(cycle(20_000), { maxWork: 70_000 }),
      );
      expect(error).toMatchObject({ reason: 'WorkLimit' });
    }),
  );

  it.effect('tries each distinct ordering once when a triple is in many graphs', () =>
    Effect.gen(function* () {
      const quads = Array.from({ length: 40 }, (_, index) =>
        Term.quad(
          node(index % 2),
          predicate,
          node(2 + (index % 2)),
          Term.namedNode(`urn:g${Math.floor(index / 2)}`),
        ),
      );
      const { labels } = yield* Canonicalization.canonicalize(Dataset.fromIterable(quads), {
        maxWork: 1_000,
      });
      expect(HashMap.size(labels)).toBe(4);
    }),
  );

  it.effect('writes a ground triple term, and refuses one with a blank node', () =>
    Effect.gen(function* () {
      const ground = Term.quad(
        node(0),
        predicate,
        Term.triple(predicate, predicate, Term.literal('x')),
      );
      const { nquads } = yield* Canonicalization.canonicalize(Dataset.make(ground));
      expect(nquads).toBe('_:c14n0 <urn:p> <<( <urn:p> <urn:p> "x" )>> .\n');
      const error = yield* Effect.flip(
        Canonicalization.canonicalize(
          Dataset.make(Term.quad(predicate, predicate, Term.triple(node(0), predicate, predicate))),
        ),
      );
      expect(error).toMatchObject({ reason: 'UnsupportedTerm' });
    }),
  );

  it.effect('fails on a term N-Quads cannot write', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Canonicalization.canonicalize(
          Dataset.make(Term.quad(Term.namedNode('relative'), predicate, predicate)),
        ),
      );
      expect(error._tag).toBe('RdfSerializeError');
    }),
  );

  it.effect('canonicalises the empty dataset to the empty document', () =>
    Effect.gen(function* () {
      const { nquads, labels } = yield* Canonicalization.canonicalize(Dataset.empty);
      expect(nquads).toBe('');
      expect(HashMap.get(labels, 'x')).toEqual(Option.none());
    }),
  );
});

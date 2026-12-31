import { describe, expect, it } from '@effect/vitest';
import { Dataset, Isomorphism, Term } from '../src/index.ts';

const namedNode = Term.namedNode('http://example.org/p');
const blankNode = Term.blankNode;

const cycle = (labels: ReadonlyArray<string>) =>
  labels.map((label, index) =>
    Term.quad(blankNode(label), namedNode, blankNode(labels[(index + 1) % labels.length])),
  );

const largeGraph = (prefix: string) =>
  Dataset.fromIterable(
    Array.from({ length: 20_000 }, (_, index) =>
      Term.quad(blankNode(`${prefix}${index}`), namedNode, Term.literal(String(index))),
    ),
  );

describe('Isomorphism', () => {
  it('detects isomorphic graphs with renamed blank nodes', () => {
    const firstDataset = Dataset.make(
      Term.quad(blankNode('a'), namedNode, blankNode('b')),
      Term.quad(blankNode('b'), namedNode, blankNode('a')),
      Term.quad(blankNode('a'), namedNode, Term.literal('1')),
    );
    const secondDataset = Dataset.make(
      Term.quad(blankNode('y'), namedNode, blankNode('x')),
      Term.quad(blankNode('x'), namedNode, blankNode('y')),
      Term.quad(blankNode('x'), namedNode, Term.literal('1')),
    );
    expect(Isomorphism.isomorphic(firstDataset, secondDataset)).toBe(true);
  });

  it('rejects non-isomorphic graphs', () => {
    // a 6-cycle vs two 3-cycles: indistinguishable by naive refinement
    const six = Dataset.fromIterable(cycle(['1', '2', '3', '4', '5', '6']));
    const threes = Dataset.fromIterable([...cycle(['a', 'b', 'c']), ...cycle(['d', 'e', 'f'])]);
    expect(Isomorphism.isomorphic(six, threes)).toBe(false);
    expect(
      Isomorphism.isomorphic(six, Dataset.fromIterable(cycle(['f', 'e', 'd', 'c', 'b', 'a']))),
    ).toBe(true);
  });

  it('handles blank nodes inside triple terms', () => {
    const firstDataset = Dataset.make(
      Term.quad(
        blankNode('r'),
        namedNode,
        Term.triple(blankNode('s'), namedNode, Term.literal('o')),
      ),
    );
    const secondDataset = Dataset.make(
      Term.quad(
        blankNode('q'),
        namedNode,
        Term.triple(blankNode('t'), namedNode, Term.literal('o')),
      ),
    );
    const thirdDataset = Dataset.make(
      Term.quad(
        blankNode('q'),
        namedNode,
        Term.triple(blankNode('q'), namedNode, Term.literal('o')),
      ),
    );
    expect(Isomorphism.isomorphic(firstDataset, secondDataset)).toBe(true);
    expect(Isomorphism.isomorphic(firstDataset, thirdDataset)).toBe(false);
  });

  it('relabels deterministically', () => {
    const firstDataset = Dataset.make(Term.quad(blankNode('a'), namedNode, Term.literal('1')));
    const secondDataset = Dataset.make(Term.quad(blankNode('zz'), namedNode, Term.literal('1')));
    expect(Dataset.toNQuads(Isomorphism.relabel(firstDataset))).toBe(
      Dataset.toNQuads(Isomorphism.relabel(secondDataset)),
    );
  });
});

describe('Isomorphism (large graphs)', () => {
  it('handles many blank nodes without overflowing the stack', () => {
    expect(Isomorphism.isomorphic(largeGraph('x'), largeGraph('y'))).toBe(true);
  });
});

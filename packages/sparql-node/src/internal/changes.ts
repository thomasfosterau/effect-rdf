/**
 * Changes to a store as bytes, so that one encoding, in shared memory, serves
 * every worker. A structured clone drops the prototypes of terms, hence the
 * tuples.
 */
import * as Array from 'effect/Array';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as v8 from 'node:v8';
import * as Term from '@thomasfosterau/effect-rdf/Term';

export type NamedGraph = Term.NamedNode | Term.BlankNode;

/** A committed change to a store. */
export type Change =
  | { readonly _tag: 'Insert'; readonly quads: ReadonlyArray<Term.Quad> }
  | { readonly _tag: 'Delete'; readonly quads: ReadonlyArray<Term.Quad> }
  | { readonly _tag: 'Create'; readonly graph: NamedGraph }
  | { readonly _tag: 'Drop'; readonly graph: NamedGraph }
  | { readonly _tag: 'Clear'; readonly graph: Term.Graph };

/** A term; the numbers are the positions of other terms in the table. */
type WireTerm =
  | { readonly _tag: 'NamedNode'; readonly value: string }
  | { readonly _tag: 'BlankNode'; readonly value: string }
  | {
      readonly _tag: 'Literal';
      readonly value: string;
      readonly datatype: number;
      readonly language: string;
      readonly direction: Term.Direction | '';
    }
  | {
      readonly _tag: 'Triple';
      readonly subject: number;
      readonly predicate: number;
      readonly object: number;
    }
  | { readonly _tag: 'DefaultGraph' };

/** The distinct terms of the changes, and the changes as positions in that table. */
interface WireChanges {
  readonly terms: ReadonlyArray<WireTerm>;
  /** Four positions per quad, or the graph's alone. */
  readonly changes: ReadonlyArray<{ readonly _tag: Change['_tag']; readonly at: Uint32Array }>;
}

const makeTable = () => {
  const terms: Array<WireTerm> = [];
  const positions = new Map<string, number>();
  const encode = (term: Term.Term): WireTerm => {
    if (Term.isNamedNode(term)) return { _tag: 'NamedNode', value: term.value };
    if (Term.isBlankNode(term)) return { _tag: 'BlankNode', value: term.value };
    if (Term.isLiteral(term)) {
      return {
        _tag: 'Literal',
        value: term.value,
        datatype: positionOf(term.datatype),
        language: term.language,
        direction: Option.getOrElse(term.direction, () => ''),
      };
    }
    if (Term.isTriple(term)) {
      return {
        _tag: 'Triple',
        subject: positionOf(term.subject),
        predicate: positionOf(term.predicate),
        object: positionOf(term.object),
      };
    }
    return { _tag: 'DefaultGraph' };
  };
  // Parts come before the term that uses them, so decoding takes one pass.
  const positionOf = (term: Term.Term): number => {
    const known = positions.get(term.key);
    if (known !== undefined) return known;
    const position = terms.push(encode(term)) - 1;
    positions.set(term.key, position);
    return position;
  };
  return { terms, positionOf };
};

/** Encodes changes, in order, into shared memory. */
export const encode = (changes: ReadonlyArray<Change>): Uint8Array => {
  const { terms, positionOf } = makeTable();
  const encodeQuads = (quads: ReadonlyArray<Term.Quad>): Uint32Array => {
    const at = new Uint32Array(quads.length * 4);
    quads.forEach((quad, index) => {
      at[index * 4] = positionOf(quad.subject);
      at[index * 4 + 1] = positionOf(quad.predicate);
      at[index * 4 + 2] = positionOf(quad.object);
      at[index * 4 + 3] = positionOf(quad.graph);
    });
    return at;
  };
  const wire: WireChanges = {
    terms,
    changes: changes.map((change) => ({
      _tag: change._tag,
      at: 'quads' in change ? encodeQuads(change.quads) : Uint32Array.of(positionOf(change.graph)),
    })),
  };
  const bytes = v8.serialize(wire);
  const shared = new Uint8Array(new SharedArrayBuffer(bytes.length));
  shared.set(bytes);
  return shared;
};

const isNamedGraph = (term: Term.Term): term is NamedGraph =>
  Term.isNamedNode(term) || Term.isBlankNode(term);
const isGraph = (term: Term.Term): term is Term.Graph =>
  Term.isDefaultGraph(term) || isNamedGraph(term);

/** Bytes that `encode` did not write. */
class CorruptChanges extends Schema.TaggedError<
  CorruptChanges,
  { readonly brand: unique symbol }
>()('CorruptChanges', {}) {}

/** The term at a position, which `encode` chose to fit. */
const termAt = <T extends Term.Term>(
  terms: ReadonlyArray<Term.Term>,
  is: (term: Term.Term) => term is T,
  position = -1,
): T => {
  const term = terms[position];
  if (term !== undefined && is(term)) return term;
  throw new CorruptChanges();
};

/**
 * Blank nodes get a `d` in front of their label. Each thread labels the blank
 * nodes it makes `b0`, `b1`, …, so without it one that a query makes in a
 * worker could pass for one of the data's, made on the main thread.
 */
const decodeTerm = (wire: WireTerm, decoded: ReadonlyArray<Term.Term>): Term.Term =>
  Match.value(wire).pipe(
    Match.tag('NamedNode', ({ value }): Term.Term => Term.namedNode(value)),
    Match.tag('BlankNode', ({ value }) => Term.blankNode(`d${value}`)),
    Match.tag('Literal', ({ value, datatype, language, direction }) => {
      const type = termAt(decoded, Term.isNamedNode, datatype);
      return direction === ''
        ? new Term.Literal(value, type, language)
        : new Term.Literal(value, type, language, direction);
    }),
    Match.tag('Triple', ({ subject, predicate, object }) =>
      Term.triple(
        termAt(decoded, Term.isSubject, subject),
        termAt(decoded, Term.isNamedNode, predicate),
        termAt(decoded, Term.isObject, object),
      ),
    ),
    Match.tag('DefaultGraph', () => Term.defaultGraph),
    Match.exhaustive,
  );

/** Decodes what `encode` wrote; equal terms come back as one object. */
export const decode = (bytes: Uint8Array): ReadonlyArray<Change> => {
  const wire: WireChanges = v8.deserialize(bytes);
  const terms: Array<Term.Term> = [];
  wire.terms.forEach((term) => terms.push(decodeTerm(term, terms)));
  const quadsOf = (at: Uint32Array) =>
    // `Array.makeBy` makes at least one.
    at.length < 4
      ? []
      : Array.makeBy(
          at.length / 4,
          (index) =>
            new Term.Quad(
              termAt(terms, Term.isSubject, at[index * 4]),
              termAt(terms, Term.isNamedNode, at[index * 4 + 1]),
              termAt(terms, Term.isObject, at[index * 4 + 2]),
              termAt(terms, isGraph, at[index * 4 + 3]),
            ),
        );
  return wire.changes.map(({ _tag, at }) =>
    Match.value(_tag).pipe(
      Match.whenOr('Insert', 'Delete', (tag): Change => ({ _tag: tag, quads: quadsOf(at) })),
      Match.whenOr('Create', 'Drop', (tag): Change => ({
        _tag: tag,
        graph: termAt(terms, isNamedGraph, at[0]),
      })),
      Match.when('Clear', (tag): Change => ({ _tag: tag, graph: termAt(terms, isGraph, at[0]) })),
      Match.exhaustive,
    ),
  );
};

import { describe, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import { Dataset, Isomorphism, Serialization, Term } from '@thomasfosterau/effect-rdf';
import { RdfXml, Xml } from '../../src/rdfxml/index.ts';

// RDF/XML describes one graph, so every quad is moved into the default graph, and XML 1.0 cannot
// carry every character (control characters, lone surrogates), so quads whose literals hold one
// are dropped.
const xmlSafe = (term: Term.Term): boolean =>
  Term.isTriple(term)
    ? xmlSafe(term.subject) && xmlSafe(term.object)
    : !Term.isLiteral(term) || Xml.isValidText(term.value);

const representable = (ds: Dataset.Dataset): Dataset.Dataset =>
  Dataset.map(
    Dataset.filter(ds, (quad) => xmlSafe(quad.object)),
    (quad) => Term.quad(quad.subject, quad.predicate, quad.object),
  );

// A predicate is written as a QName, so one with no NCName suffix (`<http://example.org/1>`)
// cannot be written at all.
const qnameable = (term: Term.Term): boolean =>
  !Term.isTriple(term) ||
  (Option.isSome(RdfXml.splitIri(term.predicate.value)) &&
    qnameable(term.subject) &&
    qnameable(term.object));

const writable = (ds: Dataset.Dataset): boolean =>
  Dataset.every(ds, (quad) => qnameable(Term.triple(quad.subject, quad.predicate, quad.object)));

// Property: parsing what the serialiser writes gives back an isomorphic graph, over generated
// datasets (core's `DatasetSchema` arbitrary); a graph with a predicate that has no QName fails
// with a typed error instead of being written.
describe('round trip (property)', () => {
  it.effect.prop(
    'RDF/XML: parse(serialize(g)) is isomorphic to g',
    { ds: Dataset.DatasetSchema },
    ({ ds }) =>
      Effect.gen(function* () {
        const input = representable(ds);
        if (!writable(input)) {
          const failure = yield* Effect.flip(RdfXml.serialize(input));
          return failure instanceof Serialization.RdfSerializeError;
        }
        const text = yield* RdfXml.serialize(input);
        const back = yield* RdfXml.parse(text);

        return Isomorphism.isomorphic(back.dataset, input);
      }),
    { arbitrary: { runs: 50 } },
  );
});

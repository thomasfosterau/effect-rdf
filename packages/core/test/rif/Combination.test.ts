import { assert, describe, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Ref from 'effect/Ref';
import { Dataset, Term } from '@thomasfosterau/effect-rdf';
import { Combination, Document, Loader, Reasoner } from '@thomasfosterau/effect-rdf/rif';
import { all, atom, frame, rule } from './support/rules.ts';

const { fact } = Document;
const { Simple } = Combination.profiles;

const graph = Dataset.fromIterable([
  Term.quad(Term.namedNode('urn:s'), Term.namedNode('urn:p'), Term.namedNode('urn:o')),
]);

const main = Document.make(
  [rule(atom('found'), atom('there'), frame('s', 'p', 'o'))],
  [{ location: 'urn:other' }, { location: 'urn:graph', profile: Simple }],
);

const sources = {
  // It imports itself, and the graph once more.
  documents: {
    'urn:other': Document.make(
      [fact(atom('there'))],
      [{ location: 'urn:other' }, { location: 'urn:graph', profile: Simple }],
    ),
  },
  graphs: { 'urn:graph': graph },
};

describe('load', () => {
  it.effect('follows imports, and loads each thing once', () =>
    Effect.gen(function* () {
      const loaded = yield* Ref.make(0);
      const inMemory = Loader.make(sources);
      const counting = Loader.Loader.of({
        document: (iri) =>
          Effect.andThen(
            Ref.update(loaded, (count) => count + 1),
            inMemory.document(iri),
          ),
        graph: (iri) =>
          Effect.andThen(
            Ref.update(loaded, (count) => count + 1),
            inMemory.graph(iri),
          ),
      });
      const combination = yield* Combination.load({ documents: [main] }).pipe(
        Effect.provideService(Loader.Loader, counting),
      );
      assert.strictEqual(yield* Ref.get(loaded), 2);
      assert.isTrue(yield* Reasoner.entails(combination, all(atom('found'))));
    }),
  );

  it.effect('fails on what the loader does not have', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(Combination.load({ locations: ['urn:missing'] }));
      assert(Predicate.isTagged(error, 'RifLoadError'));
      assert.strictEqual(error.iri, 'urn:missing');
    }).pipe(Effect.provideService(Loader.Loader, Loader.make(sources))),
  );

  it.effect('stops at imports without an end', () =>
    Effect.gen(function* () {
      const endless = Loader.Loader.of({
        document: (iri) => Effect.succeed(Document.make([], [{ location: `${iri}x` }])),
        graph: () => Effect.succeed(Dataset.empty),
      });
      const error = yield* Combination.load({ locations: ['urn:x'] }).pipe(
        Effect.provideService(Loader.Loader, endless),
        Effect.flip,
      );
      assert.strictEqual(error._tag, 'RifError');
    }),
  );
});

describe('make', () => {
  it.effect('fails on imports, which it does not load', () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* Effect.flip(Combination.make([main])))._tag, 'RifError');
    }),
  );
});

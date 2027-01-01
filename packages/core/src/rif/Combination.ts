/**
 * RIF-RDF combinations: documents and the RDF graphs they are used with.
 *
 * @since 0.9.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as HashSet from 'effect/HashSet';
import type * as Dataset from '../Dataset.ts';
import { type Document, type Import, RifError } from './Document.ts';
import { Loader, type RifLoadError } from './Loader.ts';

/**
 * An RDF graph and the entailment regime it is interpreted under, by its IRI:
 * `http://www.w3.org/ns/entailment/Simple` and so on.
 *
 * @since 0.9.0
 * @category models
 */
export interface Graph {
  /** Every graph of the dataset is read as one. */
  readonly dataset: Dataset.Dataset;
  readonly profile: string;
}

/**
 * @since 0.9.0
 * @category models
 */
export interface Combination {
  readonly documents: ReadonlyArray<Document>;
  readonly graphs: ReadonlyArray<Graph>;
}

const ENTAILMENT = 'http://www.w3.org/ns/entailment/';

/**
 * The profiles a graph can be imported with that a reasoner here supports.
 *
 * @since 0.9.0
 * @category constants
 */
export const profiles = {
  Simple: `${ENTAILMENT}Simple`,
  RDF: `${ENTAILMENT}RDF`,
  RDFS: `${ENTAILMENT}RDFS`,
} as const;

/**
 * Combines documents and graphs. A document that imports anything is an error
 * here: use `load`.
 *
 * @since 0.9.0
 * @category constructors
 */
export const make = (
  documents: Iterable<Document>,
  graphs: Iterable<Graph> = [],
): Effect.Effect<Combination, RifError> =>
  Effect.suspend(() => {
    const all = Array.fromIterable(documents);
    const [imported] = all.flatMap(({ imports }) => imports);
    return imported === undefined
      ? Effect.succeed({ documents: all, graphs: Array.fromIterable(graphs) })
      : Effect.fail(
          new RifError({ message: `<${imported.location}> is imported but was not loaded` }),
        );
  });

/** More than this many imports is taken for a chain without an end. */
const MAX_IMPORTS = 1000;

/**
 * Combines documents and graphs with everything the documents import, and what
 * that imports in turn. Something imported twice is loaded once.
 *
 * @since 0.9.0
 * @category constructors
 */
export const load = (options: {
  readonly documents?: Iterable<Document>;
  /** The IRIs of more documents, to be loaded. */
  readonly locations?: Iterable<string>;
  readonly graphs?: Iterable<Graph>;
}): Effect.Effect<Combination, RifError | RifLoadError, Loader> =>
  Effect.gen(function* () {
    const loader = yield* Loader;
    const documents = Array.fromIterable(options.documents ?? []);
    const graphs = Array.fromIterable(options.graphs ?? []);
    const follow = (
      pending: ReadonlyArray<Import>,
      seen: HashSet.HashSet<string>,
    ): Effect.Effect<void, RifError | RifLoadError> => {
      const fresh = [...new Map(pending.map((item) => [keyOf(item), item])).values()].filter(
        (item) => !HashSet.has(seen, keyOf(item)),
      );
      if (!Array.isReadonlyArrayNonEmpty(fresh)) return Effect.void;
      const known = HashSet.union(seen, HashSet.fromIterable(fresh.map(keyOf)));
      if (HashSet.size(known) > MAX_IMPORTS)
        return Effect.fail(
          new RifError({ message: `More than ${MAX_IMPORTS} documents and graphs are imported` }),
        );
      return Effect.forEach(
        fresh,
        ({ location, profile }) =>
          profile === undefined
            ? Effect.map(loader.document(location), (document) => {
                documents.push(document);
                return document.imports;
              })
            : Effect.map(loader.graph(location), (dataset): ReadonlyArray<Import> => {
                graphs.push({ dataset, profile });
                return [];
              }),
        { concurrency: 1 },
      ).pipe(Effect.flatMap((imports) => follow(Array.flatten(imports), known)));
    };
    yield* follow(
      [
        ...Array.map(Array.fromIterable(options.locations ?? []), (location) => ({ location })),
        ...documents.flatMap(({ imports }) => imports),
      ],
      HashSet.empty(),
    );

    return { documents, graphs };
  });

const keyOf = ({ location, profile }: Import): string => `${profile ?? ''} ${location}`;

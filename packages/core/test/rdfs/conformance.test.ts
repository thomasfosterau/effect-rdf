/**
 * The W3C RDF 1.1 and RDF 1.2 Semantics tests. A positive test passes when the
 * action simply entails the result graph, a negative one when it doesn't;
 * under the RDF and RDFS regimes the action is first closed with
 * `Rdfs.closure(…, { full: true })`. Not run: tests that recognise datatypes
 * (D-entailment) and inconsistency tests (`mf:result false`), which the
 * closure doesn't implement.
 */
import { describe, expect, it } from '@effect/vitest';
import { Dataset, Rdfs, Term } from '@thomasfosterau/effect-rdf';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Record from 'effect/Record';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Turtle } from '../../src/turtle/index.ts';

const suites =
  process.env['RDF_TEST_SUITES'] ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../.test-suites');
const rdfDir = path.join(suites, 'rdf-tests', 'rdf');
const exists = fs.existsSync(rdfDir);

const REGIMES = MutableHashSet.make('simple', 'RDF', 'RDFS');

/** Tests deliberately skipped, with the reason. */
const SKIP: Record.ReadonlyRecord<string, string> = {
  'triple-terms-propositions': 'the closure has no RDF 1.2 rdfs:Proposition rules',
  'reifies-range': 'the closure has no RDF 1.2 rdfs:Proposition rules',
};

const MF = 'http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const mf = (local: string) => Term.namedNode(MF + local);
const rdfFirst = Term.namedNode(`${RDF}first`);
const rdfRest = Term.namedNode(`${RDF}rest`);
const rdfType = Term.namedNode(`${RDF}type`);

interface Entry {
  readonly name: string;
  readonly regime: string;
  readonly positive: boolean;
  readonly action: string;
  readonly result: string;
}

const listItems = (ds: Dataset.Dataset, head: Term.Object): ReadonlyArray<Term.Object> =>
  Term.isNamedNode(head) && head.value === `${RDF}nil`
    ? []
    : Term.isLiteral(head) || Term.isTriple(head)
      ? []
      : [
          ...Dataset.objectsOf(ds, head, rdfFirst),
          ...Array.flatMap(Dataset.objectsOf(ds, head, rdfRest), (rest) => listItems(ds, rest)),
        ];

const parseFile = (file: string) =>
  Turtle.parse(fs.readFileSync(file, 'utf8'), { baseIri: `file://${file}` }).pipe(
    Effect.map((parseResult) => parseResult.dataset),
  );

const valueOf = (option: Option.Option<Term.Object>): string =>
  Option.match(option, {
    onNone: () => '',
    onSome: (item) => (Term.isLiteral(item) || Term.isNamedNode(item) ? item.value : ''),
  });

const toEntry = (ds: Dataset.Dataset, entry: Term.Object): ReadonlyArray<Entry> => {
  if (!Term.isNamedNode(entry)) return [];
  const one = (text: string) => Array.head(Dataset.objectsOf(ds, entry, mf(text)));
  const type = valueOf(Array.head(Dataset.objectsOf(ds, entry, rdfType)));
  const result = valueOf(one('result'));
  const recognised = Array.flatMap(
    Dataset.objectsOf(ds, entry, mf('recognizedDatatypes')),
    (item) => listItems(ds, item),
  );
  const regime = valueOf(one('entailmentRegime'));
  const runnable =
    MutableHashSet.has(REGIMES, regime) &&
    (type === `${MF}PositiveEntailmentTest` || type === `${MF}NegativeEntailmentTest`) &&
    result.startsWith('file:') &&
    !Array.isReadonlyArrayNonEmpty(recognised);
  return runnable
    ? [
        {
          name: valueOf(one('name')),
          regime,
          positive: type === `${MF}PositiveEntailmentTest`,
          action: fileURLToPath(valueOf(one('action'))),
          result: fileURLToPath(result),
        },
      ]
    : [];
};

const readManifest = Effect.fn('readManifest')(function* (dir: string) {
  const ds = yield* parseFile(path.join(dir, 'manifest.ttl'));

  const lists = Array.map(Dataset.match(ds, { predicate: mf('entries') }), (quad) => quad.object);
  const items: ReadonlyArray<Term.Object> = Array.flatMap(lists, (list) => listItems(ds, list));
  return Array.flatMap(items, (item) => toEntry(ds, item));
});

type Mapping = HashMap.HashMap<string, Term.Term>;

/** Matches a pattern term against a graph term; a blank node keeps the term it was first bound to. */
const bind = (pattern: Term.Term, target: Term.Term, mapping: Mapping): Option.Option<Mapping> => {
  if (Term.isBlankNode(pattern))
    return Option.match(HashMap.get(mapping, pattern.key), {
      onNone: () => Option.some(HashMap.set(mapping, pattern.key, target)),
      onSome: (bound) => (bound.key === target.key ? Option.some(mapping) : Option.none()),
    });
  // A blank node inside a triple term has the same scope as one outside it.
  if (Term.isTriple(pattern) && Term.isTriple(target))
    return bind(pattern.subject, target.subject, mapping).pipe(
      Option.flatMap((m1) => bind(pattern.predicate, target.predicate, m1)),
      Option.flatMap((m2) => bind(pattern.object, target.object, m2)),
    );
  return pattern.key === target.key ? Option.some(mapping) : Option.none();
};

/** Whether `graph` simply entails `pattern`: some mapping of its blank nodes puts every triple in `graph`. */
const entails = (graph: Dataset.Dataset, pattern: Dataset.Dataset): boolean => {
  const quads = Array.fromIterable(pattern);
  const all = Array.fromIterable(graph);
  const search = (index: number, mapping: Mapping): boolean =>
    Option.match(Array.get(quads, index), {
      onNone: () => true,
      onSome: (quad) =>
        all.some((target) =>
          Option.exists(
            bind(quad.subject, target.subject, mapping).pipe(
              Option.flatMap((m1) => bind(quad.predicate, target.predicate, m1)),
              Option.flatMap((m2) => bind(quad.object, target.object, m2)),
            ),
            (m3) => search(index + 1, m3),
          ),
        ),
    });
  return search(0, HashMap.empty());
};

const isSkipped = (entry: Entry): boolean => Record.has(SKIP, entry.name);

describe.skipIf(!exists)('RDF Semantics, entailment', () => {
  ['rdf11/rdf-mt', 'rdf12/rdf-semantics'].forEach((suite) => {
    const entries = exists ? Effect.runSync(readManifest(path.join(rdfDir, suite))) : [];
    describe(suite, () => {
      it('has entries', () => {
        expect(entries.length).toBeGreaterThan(5);
      });

      entries.filter(isSkipped).forEach((entry) => {
        it.skip(`${entry.regime}: ${entry.name} (skipped: ${SKIP[entry.name]})`, () => {});
      });

      Array.filter(entries, (entry) => !isSkipped(entry)).forEach((entry) => {
        it.effect(`${entry.regime}: ${entry.name}`, () =>
          Effect.gen(function* () {
            const action = yield* parseFile(entry.action);
            const expected = yield* parseFile(entry.result);
            const graph = entry.regime === 'simple' ? action : Rdfs.closure(action, { full: true });
            expect(entails(graph, expected)).toBe(entry.positive);
          }),
        );
      });
    });
  });
});

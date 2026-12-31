/**
 * The W3C RDF 1.1 Semantics tests under the RDFS entailment regime, run
 * against `Rdfs.closure(…, { full: true })`: a positive test passes when the
 * closure simply entails the result graph, a negative one when it doesn't.
 * Not run: tests that recognise datatypes (D-entailment) and inconsistency
 * tests (`mf:result false`), which the closure doesn't implement.
 */
import { describe, expect, it } from '@effect/vitest';
import { Dataset, Rdfs, Term } from '@thomasfosterau/effect-rdf';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as Option from 'effect/Option';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Turtle } from '../../src/turtle/index.ts';

const suites =
  process.env['RDF_TEST_SUITES'] ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../.test-suites');
const dir = path.join(suites, 'rdf-tests', 'rdf', 'rdf11', 'rdf-mt');
const exists = fs.existsSync(dir);

const MF = 'http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const mf = (local: string) => Term.namedNode(MF + local);
const rdfFirst = Term.namedNode(`${RDF}first`);
const rdfRest = Term.namedNode(`${RDF}rest`);
const rdfType = Term.namedNode(`${RDF}type`);

interface Entry {
  readonly name: string;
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
  const runnable =
    valueOf(one('entailmentRegime')) === 'RDFS' &&
    (type === `${MF}PositiveEntailmentTest` || type === `${MF}NegativeEntailmentTest`) &&
    result.startsWith('file:') &&
    !Array.isReadonlyArrayNonEmpty(recognised);
  return runnable
    ? [
        {
          name: valueOf(one('name')),
          positive: type === `${MF}PositiveEntailmentTest`,
          action: fileURLToPath(valueOf(one('action'))),
          result: fileURLToPath(result),
        },
      ]
    : [];
};

const readManifest = Effect.fn('readManifest')(function* () {
  const ds = yield* parseFile(path.join(dir, 'manifest.ttl'));

  const lists = Array.map(Dataset.match(ds, { predicate: mf('entries') }), (quad) => quad.object);
  const items: ReadonlyArray<Term.Object> = Array.flatMap(lists, (list) => listItems(ds, list));
  return Array.flatMap(items, (item) => toEntry(ds, item));
});

type Mapping = HashMap.HashMap<string, Term.Term>;

const resolve = (term: Term.Term, mapping: Mapping): Term.Term =>
  Term.isBlankNode(term) ? Option.getOrElse(HashMap.get(mapping, term.key), () => term) : term;

const bind = (
  firstTerm: Term.Term,
  secondTerm: Term.Term,
  mapping: Mapping,
): Option.Option<Mapping> => {
  const term = resolve(firstTerm, mapping);
  if (Term.isBlankNode(term) && !HashMap.has(mapping, term.key))
    return Option.some(HashMap.set(mapping, term.key, secondTerm));
  return term.key === secondTerm.key ? Option.some(mapping) : Option.none();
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

describe.skipIf(!exists)('RDF 1.1 Semantics, RDFS entailment', () => {
  const entries = exists ? Effect.runSync(readManifest()) : [];

  it('has entries', () => {
    expect(entries.length).toBeGreaterThan(5);
  });

  entries.forEach((entry) => {
    it.effect(entry.name, () =>
      Effect.gen(function* () {
        const action = yield* parseFile(entry.action);
        const expected = yield* parseFile(entry.result);
        expect(entails(Rdfs.closure(action, { full: true }), expected)).toBe(entry.positive);
      }),
    );
  });
});

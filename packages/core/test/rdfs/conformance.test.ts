/**
 * The W3C RDF 1.1 Semantics tests under the RDFS entailment regime, run
 * against `Rdfs.closure(…, { full: true })`: a positive test passes when the
 * closure simply entails the result graph, a negative one when it doesn't.
 * Not run: tests that recognise datatypes (D-entailment) and inconsistency
 * tests (`mf:result false`), which the closure doesn't implement.
 */
import { describe, expect, it } from '@effect/vitest';
import { Dataset, Rdfs, Term } from '@thomasfosterau/effect-rdf';
import * as Arr from 'effect/Array';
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
          ...Arr.flatMap(Dataset.objectsOf(ds, head, rdfRest), (rest) => listItems(ds, rest)),
        ];

const parseFile = (file: string) =>
  Turtle.parse(fs.readFileSync(file, 'utf8'), { baseIri: `file://${file}` }).pipe(
    Effect.map((r) => r.dataset),
  );

const valueOf = (t: Option.Option<Term.Object>): string =>
  Option.match(t, {
    onNone: () => '',
    onSome: (x) => (Term.isLiteral(x) || Term.isNamedNode(x) ? x.value : ''),
  });

const toEntry = (ds: Dataset.Dataset, e: Term.Object): ReadonlyArray<Entry> => {
  if (!Term.isNamedNode(e)) return [];
  const one = (p: string) => Arr.head(Dataset.objectsOf(ds, e, mf(p)));
  const type = valueOf(Arr.head(Dataset.objectsOf(ds, e, rdfType)));
  const result = valueOf(one('result'));
  const recognised = Arr.flatMap(Dataset.objectsOf(ds, e, mf('recognizedDatatypes')), (l) =>
    listItems(ds, l),
  );
  const runnable =
    valueOf(one('entailmentRegime')) === 'RDFS' &&
    (type === `${MF}PositiveEntailmentTest` || type === `${MF}NegativeEntailmentTest`) &&
    result.startsWith('file:') &&
    !Arr.isReadonlyArrayNonEmpty(recognised);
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
  const lists = Arr.map(Dataset.match(ds, { predicate: mf('entries') }), (q) => q.object);
  const items: ReadonlyArray<Term.Object> = Arr.flatMap(lists, (l) => listItems(ds, l));
  return Arr.flatMap(items, (e) => toEntry(ds, e));
});

type Mapping = HashMap.HashMap<string, Term.Term>;

const resolve = (t: Term.Term, m: Mapping): Term.Term =>
  Term.isBlankNode(t) ? Option.getOrElse(HashMap.get(m, t.key), () => t) : t;

const bind = (p: Term.Term, g: Term.Term, m: Mapping): Option.Option<Mapping> => {
  const r = resolve(p, m);
  if (Term.isBlankNode(r) && !HashMap.has(m, r.key)) return Option.some(HashMap.set(m, r.key, g));
  return r.key === g.key ? Option.some(m) : Option.none();
};

/** Whether `graph` simply entails `pattern`: some mapping of its blank nodes puts every triple in `graph`. */
const entails = (graph: Dataset.Dataset, pattern: Dataset.Dataset): boolean => {
  const quads = Arr.fromIterable(pattern);
  const all = Arr.fromIterable(graph);
  const search = (i: number, m: Mapping): boolean =>
    Option.match(Arr.get(quads, i), {
      onNone: () => true,
      onSome: (q) =>
        all.some((t) =>
          Option.match(
            bind(q.subject, t.subject, m).pipe(
              Option.flatMap((m1) => bind(q.predicate, t.predicate, m1)),
              Option.flatMap((m2) => bind(q.object, t.object, m2)),
            ),
            { onNone: () => false, onSome: (m3) => search(i + 1, m3) },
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

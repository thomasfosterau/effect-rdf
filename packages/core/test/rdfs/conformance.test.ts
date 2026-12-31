/**
 * The W3C RDF 1.1 and RDF 1.2 Semantics tests. A positive test passes when
 * `Entailment.entails` says the action entails the result graph under the
 * test's regime and recognised datatypes, a negative one when it says it
 * doesn't. A result of `false` stands for a contradiction: the action is
 * (positive) or isn't (negative) inconsistent.
 */
import { describe, expect, it } from '@effect/vitest';
import { Dataset, Entailment, Term } from '@thomasfosterau/effect-rdf';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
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

const REGIMES: Record.ReadonlyRecord<string, Entailment.Regime> = {
  simple: 'Simple',
  RDF: 'RDF',
  RDFS: 'RDFS',
};

/** Tests deliberately skipped, with the reason. */
const SKIP: Record.ReadonlyRecord<string, string> = {
  'rdfs-entailment-test001': 'rdf:XMLLiteral needs an XML parser, which the root entry has not',
};

const MF = 'http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const mf = (local: string) => Term.namedNode(MF + local);
const rdfFirst = Term.namedNode(`${RDF}first`);
const rdfRest = Term.namedNode(`${RDF}rest`);
const rdfType = Term.namedNode(`${RDF}type`);

interface Entry {
  readonly name: string;
  readonly regime: Entailment.Regime;
  readonly datatypes: ReadonlyArray<Term.NamedNode>;
  readonly positive: boolean;
  readonly action: string;
  /** The graph to entail; none for a contradiction. */
  readonly result: Option.Option<string>;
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
  const isTest = type === `${MF}PositiveEntailmentTest` || type === `${MF}NegativeEntailmentTest`;
  return Option.match(Record.get(REGIMES, valueOf(one('entailmentRegime'))), {
    onNone: () => [],
    onSome: (regime) =>
      isTest
        ? [
            {
              name: valueOf(one('name')),
              regime,
              datatypes: Array.filter(recognised, Term.isNamedNode),
              positive: type === `${MF}PositiveEntailmentTest`,
              action: fileURLToPath(valueOf(one('action'))),
              result: result === 'false' ? Option.none() : Option.some(fileURLToPath(result)),
            },
          ]
        : [],
  });
};

const readManifest = Effect.fn('readManifest')(function* (dir: string) {
  const ds = yield* parseFile(path.join(dir, 'manifest.ttl'));

  const lists = Array.map(Dataset.match(ds, { predicate: mf('entries') }), (quad) => quad.object);
  const items: ReadonlyArray<Term.Object> = Array.flatMap(lists, (list) => listItems(ds, list));
  return Array.flatMap(items, (item) => toEntry(ds, item));
});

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
            const options = { regime: entry.regime, datatypes: entry.datatypes };
            const holds = Option.isNone(entry.result)
              ? Array.isReadonlyArrayNonEmpty(Entailment.inconsistencies(action, options))
              : Entailment.entails(action, yield* parseFile(entry.result.value), options);
            expect(holds).toBe(entry.positive);
          }),
        );
      });
    });
  });
});

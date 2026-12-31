/**
 * Reads W3C test manifests (Turtle) into plain test case descriptions.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assert } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import { Term } from '@thomasfosterau/effect-rdf';
import { parseRdf } from './rdf.ts';

const MF = 'http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#';
const QT = 'http://www.w3.org/2001/sw/DataAccess/tests/test-query#';
const UT = 'http://www.w3.org/2009/sparql/tests/test-update#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const SD = 'http://www.w3.org/ns/sparql-service-description#';
const DAWGT = 'http://www.w3.org/2001/sw/DataAccess/tests/test-dawg#';

export const suitesDir =
  process.env.RDF_TEST_SUITES ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../.test-suites');

export interface GraphData {
  readonly file: string;
  readonly name: string;
}

export interface TestCase {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly approval: Option.Option<string>;
  readonly manifest: string;
  /** Query or update file. */
  readonly query: Option.Option<string>;
  readonly data: ReadonlyArray<string>;
  readonly graphData: ReadonlyArray<GraphData>;
  readonly serviceData: ReadonlyArray<{ endpoint: string; data: ReadonlyArray<string> }>;
  readonly result: Option.Option<string>;
  readonly resultData: ReadonlyArray<string>;
  readonly resultGraphData: ReadonlyArray<GraphData>;
  readonly updateSuccess: boolean;
  readonly requires: ReadonlyArray<string>;
  readonly laxCardinality: boolean;
  /** Entailment regimes the test holds under (`RDFS`, `OWL-Direct`, …); empty for simple entailment. */
  readonly entailmentRegimes: ReadonlyArray<string>;
}

/** The test's query or update file; fails the test when its manifest entry names none. */
export const queryFile = (testCase: TestCase): string =>
  Option.getOrElse(testCase.query, () => assert.fail(`${testCase.id} has no query or update file`));

/** The test's expected-result file; fails the test when its manifest entry names none. */
export const expectedResultFile = (testCase: TestCase): string =>
  Option.getOrElse(testCase.result, () => assert.fail(`${testCase.id} has no result file`));

type Node = Term.NamedNode | Term.BlankNode | Term.Literal;

const isNode = (term: Term.Term): term is Node =>
  Term.isNamedNode(term) || Term.isBlankNode(term) || Term.isLiteral(term);

const isNil = (term: Term.Term): boolean => Term.isNamedNode(term) && term.value === `${RDF}nil`;

class Graph {
  readonly bySubject = MutableHashMap.empty<string, Array<Term.Quad>>();
  readonly quads: ReadonlyArray<Term.Quad>;
  constructor(quads: ReadonlyArray<Term.Quad>) {
    this.quads = quads;
    quads.forEach((quad) => {
      const key = quad.subject.key;
      Option.match(MutableHashMap.get(this.bySubject, key), {
        onNone: () => MutableHashMap.set(this.bySubject, key, [quad]),
        onSome: (lower) => lower.push(quad),
      });
    });
  }
  objects(term: Term.Term, text: string): Array<Node> {
    // The manifest's objects are IRIs, blank nodes or literals (no triple terms).
    return Option.getOrElse(MutableHashMap.get(this.bySubject, term.key), () => [])
      .filter((quad) => quad.predicate.value === text)
      .map((quad) => quad.object)
      .filter(isNode);
  }
  object(term: Term.Term, text: string): Option.Option<Node> {
    return Array.head(this.objects(term, text));
  }
  /** The members of an RDF list. */
  list(head: Option.Option<Term.Term>): Array<Node> {
    const cells = Array.unfold(
      Option.filter(head, (term) => !isNil(term)),
      (node) =>
        Option.map(
          node,
          (cell) =>
            [
              cell,
              Option.filter(this.object(cell, `${RDF}rest`), (value) => !isNil(value)),
            ] as const,
        ),
    );
    return Array.flatMap(cells, (cell) => Option.toArray(this.object(cell, `${RDF}first`)));
  }
}

const toPath = (option: Option.Option<Term.Term>): Option.Option<string> =>
  Option.flatMap(option, (term) =>
    Term.isNamedNode(term) ? Option.some(fileURLToPath(term.value)) : Option.none(),
  );

const paths = (nodes: ReadonlyArray<Term.Term>): Array<string> =>
  Array.getSomes(nodes.map((node) => toPath(Option.some(node))));

/** The graph data of an action or result: a file IRI, or a node naming its graph. */
const readGraphData = (graph: Graph, term: Term.Term, text: string): Array<GraphData> =>
  graph.objects(term, text).flatMap((gd) => {
    if (Term.isNamedNode(gd)) return [{ file: fileURLToPath(gd.value), name: gd.value }];
    const name = Option.match(graph.object(gd, `${RDFS}label`), {
      onNone: () => '',
      onSome: (node) => node.value,
    });
    return Array.fromOption(
      Option.map(toPath(graph.object(gd, `${UT}graph`)), (file) => ({ file, name })),
    );
  });

/** What a test entry's `mf:action` names: its query or update, data and service data. */
interface Action {
  readonly query: Option.Option<string>;
  readonly data: Array<string>;
  readonly graphData: Array<GraphData>;
  readonly serviceData: Array<{ endpoint: string; data: Array<string> }>;
}

const noAction: Action = { query: Option.none(), data: [], graphData: [], serviceData: [] };

const readAction = (graph: Graph, action: Node): Action =>
  Term.isNamedNode(action)
    ? { ...noAction, query: Option.some(fileURLToPath(action.value)) }
    : {
        query: Option.orElse(toPath(graph.object(action, `${QT}query`)), () =>
          toPath(graph.object(action, `${UT}request`)),
        ),
        data: paths([...graph.objects(action, `${QT}data`), ...graph.objects(action, `${UT}data`)]),
        graphData: [
          ...readGraphData(graph, action, `${QT}graphData`),
          ...readGraphData(graph, action, `${UT}graphData`),
        ],
        serviceData: graph.objects(action, `${QT}serviceData`).map((sd) => ({
          endpoint: Option.match(graph.object(sd, `${QT}endpoint`), {
            onNone: () => '',
            onSome: (node) => node.value,
          }),
          data: paths(graph.objects(sd, `${QT}data`)),
        })),
      };

/** What a test entry's `mf:result` names: its result file, or an update's expected data. */
interface Outcome {
  readonly result: Option.Option<string>;
  readonly resultData: Array<string>;
  readonly resultGraphData: Array<GraphData>;
  readonly updateSuccess: boolean;
}

const noOutcome: Outcome = {
  result: Option.none(),
  resultData: [],
  resultGraphData: [],
  updateSuccess: true,
};

const readOutcome = (graph: Graph, result: Node): Outcome =>
  Term.isNamedNode(result)
    ? { ...noOutcome, result: Option.some(fileURLToPath(result.value)) }
    : {
        result: Option.none(),
        resultData: paths(graph.objects(result, `${UT}data`)),
        resultGraphData: readGraphData(graph, result, `${UT}graphData`),
        updateSuccess: !Option.exists(
          graph.object(result, `${UT}result`),
          (node) => node.value !== `${UT}success`,
        ),
      };

/** The action's `sd:entailmentRegime`: one regime, or a list of them. */
const readRegimes = (graph: Graph, action: Option.Option<Node>): Array<string> => {
  const regime = Option.flatMap(action, (node) => graph.object(node, `${SD}entailmentRegime`));
  const listed = graph.list(regime);
  return (Array.isReadonlyArrayEmpty(listed) ? Option.toArray(regime) : listed).map((node) =>
    node.value.replace(/.*\//, ''),
  );
};

const valueOf = (option: Option.Option<Node>): Option.Option<string> =>
  Option.map(option, (node) => node.value);

export const readManifest = (file: string): Array<TestCase> => {
  const base = pathToFileURL(file).href;
  const graph = new Graph(parseRdf(fs.readFileSync(file, 'utf8'), base, 'ttl'));
  const included = graph.quads
    .filter((quad) => quad.predicate.value === `${MF}include`)
    .flatMap((quad) => graph.list(Option.some(quad.object)))
    .flatMap((inc) =>
      Option.match(toPath(Option.some(inc)), {
        onNone: () => [],
        onSome: (text) => (fs.existsSync(text) ? readManifest(text) : []),
      }),
    );
  // Some manifests have no <> subject; find any mf:entries.
  const manifests = graph.quads
    .filter((quad) => quad.predicate.value === `${MF}entries`)
    .map((quad) => quad.subject);
  const entries = manifests.flatMap((manifest) =>
    graph.list(graph.object(manifest, `${MF}entries`)).map((entry): TestCase => {
      const type = valueOf(graph.object(entry, `${RDF}type`));
      const action = Option.match(graph.object(entry, `${MF}action`), {
        onNone: () => noAction,
        onSome: (node) => readAction(graph, node),
      });
      const outcome = Option.match(graph.object(entry, `${MF}result`), {
        onNone: () => noOutcome,
        onSome: (node) => readOutcome(graph, node),
      });
      return {
        id: entry.value,
        name: Option.getOrElse(valueOf(graph.object(entry, `${MF}name`)), () => entry.value),
        type: Option.match(type, { onNone: () => '', onSome: (text) => text.replace(/.*#/, '') }),
        approval: Option.map(valueOf(graph.object(entry, `${DAWGT}approval`)), (line) =>
          line.replace(/.*#/, ''),
        ),
        manifest: file,
        query: action.query,
        data: action.data,
        graphData: action.graphData,
        serviceData: action.serviceData,
        result: outcome.result,
        resultData: outcome.resultData,
        resultGraphData: outcome.resultGraphData,
        updateSuccess: outcome.updateSuccess,
        entailmentRegimes: readRegimes(graph, graph.object(entry, `${MF}action`)),
        requires: graph
          .objects(entry, `${MF}requires`)
          .map((node) => node.value.replace(/.*#/, '')),
        laxCardinality: Option.exists(
          valueOf(graph.object(entry, `${MF}resultCardinality`)),
          (character) => character === `${MF}LaxCardinality`,
        ),
      };
    }),
  );
  return [...included, ...entries];
};

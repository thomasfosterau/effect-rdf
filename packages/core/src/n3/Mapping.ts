/**
 * Mapping between the N3 model and core RDF datasets.
 *
 * ## N3 → RDF (`toDataset`)
 *
 * - Top-level statements become quads in the default graph.
 * - Every occurrence of a formula `{ … }` becomes a fresh blank node `_:g`
 *   used in place of the formula, and the formula's statements become quads
 *   in the named graph `_:g` (recursively for nested formulas).
 * - Collections become `rdf:first` / `rdf:rest` chains of fresh blank nodes
 *   (in the graph where the collection occurs); `()` is `rdf:nil`.
 * - IRIs, blank nodes and literals are kept as they are.
 *
 * Constructs with no RDF counterpart fail with `UnrepresentableError`:
 * variables anywhere, literals as subjects, and anything other than an IRI
 * as a predicate.
 *
 * ## RDF → N3 (`fromDataset`)
 *
 * The inverse mapping: a named graph whose name is a blank node that is also
 * used as a term (subject or object, in any graph) becomes a formula, which
 * replaces every occurrence of that blank node; well-formed `rdf:first` /
 * `rdf:rest` chains of blank nodes become collections. Graphs named by IRIs,
 * blank-node graphs that are never used as terms, cyclic graph references and
 * RDF 1.2 triple terms cannot be represented and fail with
 * `UnrepresentableError`.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as Dataset from '../Dataset.ts';
import * as Term from '../Term.ts';
import { rdf } from '../Vocab.ts';
import * as Guards from './internal/guards.ts';
import * as Lists from './internal/lists.ts';
import * as Model from './Model.ts';

/**
 * An N3 construct that has no representation in the target model (e.g. a
 * variable in an RDF dataset, or an IRI-named graph in N3).
 *
 * @since 0.1.0
 * @category errors
 */
export class UnrepresentableError extends Schema.TaggedError<
  UnrepresentableError,
  { readonly brand: unique symbol }
>()('N3UnrepresentableError', { message: Schema.String }) {}

class Failure {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

const guard = <A>(transform: () => A): Effect.Effect<A, UnrepresentableError> =>
  Effect.suspend(() =>
    Result.match(Result.try(transform), {
      onSuccess: Effect.succeed,
      onFailure: (entry) =>
        entry instanceof Failure
          ? Effect.fail(new UnrepresentableError({ message: entry.message }))
          : Effect.die(entry),
    }),
  );

/**
 * @since 0.1.0
 * @category models
 */
export interface ToDatasetOptions {
  /** Prefix for the labels of blank nodes generated for formulas and lists. */
  readonly blankNodePrefix?: string;
}

/** The state of one `toQuadsUnsafe` conversion, threaded through `rdfTerm`. */
interface Conversion {
  readonly fresh: () => Term.BlankNode;
  readonly out: Array<Term.Quad>;
  readonly statements: (f: Model.Formula, graph: Term.Graph) => void;
}

// Plain refinements rather than `Match`: `toQuadsUnsafe` runs it for every term it converts.
const rdfTerm = (
  n3Term: Model.N3Term,
  graph: Term.Graph,
  conversion: Conversion,
): Term.NamedNode | Term.BlankNode | Term.Literal => {
  if (n3Term instanceof Model.Collection) {
    const items = n3Term.items;
    if (!Array.isReadonlyArrayNonEmpty(items)) return rdf.nil;
    const nodes = Array.map(items, () => conversion.fresh());
    const head = nodes[0];
    items.forEach((item, index) => {
      const node = nodes[index] ?? head;
      conversion.out.push(new Term.Quad(node, rdf.first, rdfTerm(item, graph, conversion), graph));
      conversion.out.push(new Term.Quad(node, rdf.rest, nodes[index + 1] ?? rdf.nil, graph));
    });
    return head;
  }
  if (n3Term instanceof Model.Formula) {
    const blankNode = conversion.fresh();
    conversion.statements(n3Term, blankNode);
    return blankNode;
  }
  if (Guards.isVariable(n3Term))
    throw new Failure(`Variable ${n3Term.key} cannot be represented in RDF`);
  return n3Term;
};

/**
 * Converts a formula (or document) to quads, failing with
 * `UnrepresentableError` for constructs that are not RDF. Throws the
 * internal failure; used by `toDataset` and the parser.
 *
 * @internal
 */
export const toQuadsUnsafe = (
  self: Model.Formula,
  options?: ToDatasetOptions,
): Array<Term.Quad> => {
  const prefix = options?.blankNodePrefix ?? '';
  const reserved = MutableHashSet.fromIterable(
    Model.blankNodes(self).map((blankNode) => blankNode.value),
  );
  let counter = 0;
  let label = '';
  const fresh = (): Term.BlankNode => {
    do {
      label = `${prefix}g${(counter++).toString(36)}`;
    } while (MutableHashSet.has(reserved, label));
    return new Term.BlankNode(label);
  };
  const out: Array<Term.Quad> = [];
  const conversion: Conversion = {
    fresh,
    out,
    statements: (formula, graph) => statements(formula, graph),
  };
  const term = (n3Term: Model.N3Term, graph: Term.Graph) => rdfTerm(n3Term, graph, conversion);
  const statements = (formula: Model.Formula, graph: Term.Graph) => {
    formula.statements.forEach((statement) => {
      const subject = term(statement.subject, graph);
      const predicate = term(statement.predicate, graph);
      const object = term(statement.object, graph);
      if (Guards.isLiteral(subject)) {
        throw new Failure(`Literal ${subject.key} cannot be the subject of an RDF triple`);
      }
      if (!Guards.isNamedNode(predicate)) {
        throw new Failure(`${predicate.key} cannot be the predicate of an RDF triple`);
      }
      out.push(new Term.Quad(subject, predicate, object, graph));
    });
  };
  statements(self, Term.defaultGraph);
  return out;
};

/**
 * Converts an N3 formula or document to a core RDF `Dataset` (see the
 * module documentation for the mapping).
 *
 * @since 0.1.0
 * @category conversions
 */
export const toDataset = (
  self: Model.Formula | Model.Document,
  options?: ToDatasetOptions,
): Effect.Effect<Dataset.Dataset, UnrepresentableError> =>
  guard(() =>
    Dataset.fromIterable(toQuadsUnsafe(Model.isFormula(self) ? self : self.formula, options)),
  );

/**
 * Whether a formula is in the RDF-compatible subset of N3 (no variables, no
 * literal subjects, only IRI predicates).
 *
 * @since 0.1.0
 * @category predicates
 */
export const isRdfCompatible = (self: Model.Formula): boolean => {
  const result = Result.try(() => toQuadsUnsafe(self));
  if (Result.isSuccess(result)) return true;
  if (result.failure instanceof Failure) return false;
  throw result.failure;
};

// -----------------------------------------------------------------------------
// RDF → N3
// -----------------------------------------------------------------------------

/** The quads of one graph, with its name. */
interface Graph {
  readonly name: Term.Graph;
  readonly quads: Array<Term.Quad>;
}

/** @internal */
export const fromQuadsUnsafe = (quads: Iterable<Term.Quad>): Model.Formula => {
  const all = Array.sort(quads, Term.compareQuads);
  const graphs = new Map<string, Graph>();
  // Occurrences of blank nodes as subject/object, per graph and in total.
  const occurrences = new Map<string, Map<string, number>>();
  const note = (term: Term.Term, graph: string) => {
    if (Guards.isTriple(term)) {
      throw new Failure(`Triple term ${term.key} cannot be represented in N3`);
    }
    if (!Guards.isBlankNode(term)) return;
    let lookup = occurrences.get(term.value);
    if (lookup === undefined) {
      lookup = new Map();
      occurrences.set(term.value, lookup);
    }
    Lists.increment(lookup, graph);
  };
  all.forEach((quad) => {
    const key = quad.graph.key;
    const graph = graphs.get(key);
    if (graph === undefined) graphs.set(key, { name: quad.graph, quads: [quad] });
    else graph.quads.push(quad);
    note(quad.subject, key);
    note(quad.object, key);
  });
  const formulaGraphs = MutableHashSet.empty<string>();
  graphs.forEach(({ name }, key) => {
    if (key === '') return;
    if (!Guards.isBlankNode(name) || !occurrences.has(name.value)) {
      throw new Failure(
        `Named graph ${name.key} cannot be represented in N3: only graphs named by blank nodes that are used as terms map to formulas`,
      );
    }
    MutableHashSet.add(formulaGraphs, name.value);
  });

  const formulas = new Map<string, Model.Formula>();
  const building = MutableHashSet.empty<string>();

  const buildGraph = (key: string): Model.Formula => {
    const graphQuads = graphs.get(key)?.quads ?? [];
    const lists = foldLists(graphQuads, key);
    const term = (target: Term.Subject | Term.Object): Model.N3Term => {
      // `note` has rejected triple terms
      if (Guards.isTriple(target))
        throw new Failure(`Triple term ${target.key} cannot be represented in N3`);
      if (!Guards.isBlankNode(target)) return target;
      const list = lists.heads.get(target.value);
      if (list !== undefined) return new Model.Collection(list.map(term));
      if (MutableHashSet.has(formulaGraphs, target.value)) return formulaOf(target.value);
      return target;
    };
    return new Model.Formula(
      graphQuads
        .filter((graphQuad) => !lists.consumed.has(graphQuad))
        .map(
          (graphQuad) =>
            new Model.Statement(
              term(graphQuad.subject),
              graphQuad.predicate,
              term(graphQuad.object),
            ),
        ),
    );
  };

  const formulaOf = (label: string): Model.Formula => {
    const cached = formulas.get(label);
    if (cached !== undefined) return cached;
    if (MutableHashSet.has(building, label)) {
      throw new Failure(`Graph _:${label} contains a reference to itself`);
    }
    MutableHashSet.add(building, label);
    const graph = buildGraph(`_:${label}`);
    MutableHashSet.remove(building, label);
    formulas.set(label, graph);
    return graph;
  };

  const foldLists = (graphQuads: ReadonlyArray<Term.Quad>, graphKey: string) => {
    const first = new Map<string, Array<Term.Quad>>();
    const rest = new Map<string, Array<Term.Quad>>();
    const other = new Map<string, number>();
    const asObject = new Map<string, number>();
    const restTargets = MutableHashSet.empty<string>();
    graphQuads.forEach((graphQuad) => {
      if (Guards.isBlankNode(graphQuad.subject)) {
        const value = graphQuad.subject.value;
        if (graphQuad.predicate.value === rdf.first.value) Lists.append(first, value, graphQuad);
        else if (graphQuad.predicate.value === rdf.rest.value) Lists.append(rest, value, graphQuad);
        else Lists.increment(other, value);
      }
      if (Guards.isBlankNode(graphQuad.object)) {
        Lists.increment(asObject, graphQuad.object.value);
        if (graphQuad.predicate.value === rdf.rest.value)
          MutableHashSet.add(restTargets, graphQuad.object.value);
      }
    });
    const local = (label: string) => {
      const occ = occurrences.get(label);
      return (
        occ !== undefined &&
        occ.size === 1 &&
        occ.has(graphKey) &&
        !MutableHashSet.has(formulaGraphs, label)
      );
    };
    // A cell: one `rdf:first` and one `rdf:rest`, in this graph only; after the head, referenced
    // only by the list
    const cellOf = (label: string, isHead: boolean): Option.Option<Lists.Cell<Term.Quad>> =>
      !local(label) ||
      (!isHead && (Lists.count(other, label) > 0 || Lists.count(asObject, label) !== 1))
        ? Option.none()
        : Option.zipWith(
            Lists.single(first, label),
            Lists.single(rest, label),
            (firstQuad, secondQuad) => [firstQuad, secondQuad],
          );
    const heads = new Map<string, Array<Term.Object>>();
    const consumed = new WeakSet<Term.Quad>();
    first.forEach((_, label) => {
      if (MutableHashSet.has(restTargets, label) || Option.isNone(cellOf(label, true))) return;
      const otherCount = Lists.count(other, label);
      const refs = Lists.count(asObject, label);
      if (!(otherCount === 0 ? refs <= 1 : refs === 0)) return;
      const cells = Lists.followList(label, cellOf);
      if (Option.isSome(cells)) Lists.record(heads, consumed, label, cells.value);
    });
    return { heads, consumed };
  };

  return buildGraph('');
};

/**
 * Converts RDF quads to an N3 formula (see the module documentation for the
 * mapping). Statements are sorted for deterministic output.
 *
 * @since 0.1.0
 * @category conversions
 */
export const fromDataset = (
  quads: Iterable<Term.Quad>,
): Effect.Effect<Model.Formula, UnrepresentableError> => guard(() => fromQuadsUnsafe(quads));

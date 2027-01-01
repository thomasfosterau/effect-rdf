/**
 * RDF Schema: class and property hierarchies, and RDFS entailment.
 *
 * @since 0.1.0
 */
import * as Dataset from './Dataset.ts';
import * as Term from './Term.ts';
import { rdf, rdfs } from './Vocab.ts';
import * as Array from 'effect/Array';
import * as HashSet from 'effect/HashSet';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Xsd from './Xsd.ts';

const transitiveClosure = (
  self: Dataset.Dataset,
  start: Term.Object,
  property: Term.NamedNode,
  direction: 'up' | 'down',
): ReadonlyArray<Term.Object> => {
  const seen = MutableHashMap.empty<string, Term.Object>();
  const stack: Array<Term.Object> = [start];
  // Depth-first, with an explicit stack: hierarchies can be deep
  for (;;) {
    const node = stack.pop();
    if (node === undefined) break;
    const next: ReadonlyArray<Term.Object> =
      direction === 'up'
        ? Term.isLiteral(node)
          ? []
          : Dataset.objectsOf(self, node, property)
        : Dataset.subjectsOf(self, property, node);
    next.forEach((value) => {
      if (!MutableHashMap.has(seen, value.key) && value.key !== start.key) {
        MutableHashMap.set(seen, value.key, value);
        stack.push(value);
      }
    });
  }
  return Array.fromIterable(MutableHashMap.values(seen));
};

/**
 * All (transitive) superclasses of a class, excluding the class itself.
 *
 * @since 0.1.0
 * @category hierarchy
 */
export const superClasses = (
  self: Dataset.Dataset,
  cls: Term.Resource,
): ReadonlyArray<Term.Object> => transitiveClosure(self, cls, rdfs.subClassOf, 'up');

/**
 * All (transitive) subclasses of a class, excluding the class itself.
 *
 * @since 0.1.0
 * @category hierarchy
 */
export const subClasses = (self: Dataset.Dataset, cls: Term.Resource): ReadonlyArray<Term.Object> =>
  transitiveClosure(self, cls, rdfs.subClassOf, 'down');

/**
 * All (transitive) superproperties of a property, excluding itself.
 *
 * @since 0.1.0
 * @category hierarchy
 */
export const superProperties = (
  self: Dataset.Dataset,
  property: Term.Resource,
): ReadonlyArray<Term.Object> => transitiveClosure(self, property, rdfs.subPropertyOf, 'up');

/**
 * All (transitive) subproperties of a property, excluding itself.
 *
 * @since 0.1.0
 * @category hierarchy
 */
export const subProperties = (
  self: Dataset.Dataset,
  property: Term.Resource,
): ReadonlyArray<Term.Object> => transitiveClosure(self, property, rdfs.subPropertyOf, 'down');

/**
 * The asserted types (`rdf:type` values) of a resource.
 *
 * @since 0.1.0
 * @category hierarchy
 */
export const types = (self: Dataset.Dataset, resource: Term.Subject): ReadonlyArray<Term.Object> =>
  Dataset.objectsOf(self, resource, rdf.type);

/**
 * Whether `resource` is an instance of `cls`, taking `rdfs:subClassOf` into
 * account.
 *
 * @since 0.1.0
 * @category hierarchy
 */
export const isInstanceOf = (
  self: Dataset.Dataset,
  resource: Term.Subject,
  cls: Term.Resource,
): boolean => {
  const asserted = types(self, resource);
  if (asserted.some((target) => target.key === cls.key)) return true;
  return asserted.some(
    (target) =>
      !Term.isLiteral(target) &&
      transitiveClosure(self, target, rdfs.subClassOf, 'up').some((state) => state.key === cls.key),
  );
};

/**
 * All instances of a class, including instances of its subclasses.
 *
 * @since 0.1.0
 * @category hierarchy
 */
export const instancesOf = (
  self: Dataset.Dataset,
  cls: Term.Resource,
): ReadonlyArray<Term.Subject> => {
  const classes = [cls, ...subClasses(self, cls)];
  const out = MutableHashMap.empty<string, Term.Subject>();
  classes.forEach((current) =>
    Dataset.subjectsOf(self, rdf.type, current).forEach((subject) => {
      MutableHashMap.set(out, subject.key, subject);
    }),
  );
  return Array.fromIterable(MutableHashMap.values(out));
};

/**
 * Options for RDFS entailment.
 *
 * @since 0.1.0
 * @category entailment
 */
export interface EntailmentOptions {
  /**
   * Include the RDF and RDFS axiomatic triples (RDF 1.2 Semantics §8 and
   * §9), the rules that make every resource an `rdfs:Resource` (rdf1, rdfs1,
   * rdfs4a, rdfs4b, rdfs6, rdfs8, rdfs10, rdfs12, rdfs13) and the one that
   * makes every triple term an `rdfs:Proposition` (rdfs14). The
   * `rdf:_n` axioms are added for the `rdf:_n` IRIs the graph uses, since
   * the family is infinite; rdfs1 covers the recognised datatypes of the
   * graph's literals. These produce many uninteresting triples; disabled by
   * default.
   */
  readonly full?: boolean;
}

/**
 * Computes the RDFS closure of the default graph (or every graph
 * independently) by forward chaining the RDFS entailment rules to a fixpoint.
 *
 * Implemented rules: rdfs2 (domain), rdfs3 (range), rdfs5 (subPropertyOf
 * transitivity), rdfs7 (subproperty inheritance), rdfs9 (type inheritance),
 * rdfs11 (subClassOf transitivity), and — when `full` is set — the RDF and
 * RDFS axiomatic triples, rdf1, rdfs1, rdfs4a, rdfs4b, rdfs6, rdfs8, rdfs10,
 * rdfs12, rdfs13 and rdfs14. Literals never become subjects (no generalized
 * RDF), though with `full` a triple term does. For what follows from the values
 * of literals, see `Entailment`.
 *
 * @since 0.1.0
 * @category entailment
 */
export const closure = (
  self: Dataset.Dataset,
  options: EntailmentOptions = {},
): Dataset.Dataset => {
  return Array.reduce(Dataset.graphs(self), self, (result, graph) =>
    Dataset.union(result, closeGraph(Dataset.graph(self, graph), graph, options.full === true)),
  );
};

const asSubject = (options: Term.Object): Option.Option<Term.Subject> =>
  Term.isLiteral(options) ? Option.none() : Option.some(options);

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const iri = (curie: string): Term.NamedNode =>
  Term.namedNode(curie.startsWith('rdfs:') ? RDFS + curie.slice(5) : RDF + curie.slice(4));

/** The finite RDF (§8) and RDFS (§9) axiomatic triples, as CURIEs. */
const axioms: ReadonlyArray<readonly [string, string, string]> = [
  ...[
    'rdf:type',
    'rdf:subject',
    'rdf:predicate',
    'rdf:object',
    'rdf:reifies',
    'rdf:first',
    'rdf:rest',
    'rdf:value',
  ].map((path) => [path, 'rdf:type', 'rdf:Property'] as const),
  ['rdf:nil', 'rdf:type', 'rdf:List'],
  ['rdf:type', 'rdfs:domain', 'rdfs:Resource'],
  ['rdfs:domain', 'rdfs:domain', 'rdf:Property'],
  ['rdfs:range', 'rdfs:domain', 'rdf:Property'],
  ['rdfs:subPropertyOf', 'rdfs:domain', 'rdf:Property'],
  ['rdfs:subClassOf', 'rdfs:domain', 'rdfs:Class'],
  ['rdf:subject', 'rdfs:domain', 'rdf:Statement'],
  ['rdf:predicate', 'rdfs:domain', 'rdf:Statement'],
  ['rdf:object', 'rdfs:domain', 'rdf:Statement'],
  ['rdf:reifies', 'rdfs:domain', 'rdfs:Resource'],
  ['rdfs:member', 'rdfs:domain', 'rdfs:Resource'],
  ['rdf:first', 'rdfs:domain', 'rdf:List'],
  ['rdf:rest', 'rdfs:domain', 'rdf:List'],
  ['rdfs:seeAlso', 'rdfs:domain', 'rdfs:Resource'],
  ['rdfs:isDefinedBy', 'rdfs:domain', 'rdfs:Resource'],
  ['rdfs:comment', 'rdfs:domain', 'rdfs:Resource'],
  ['rdfs:label', 'rdfs:domain', 'rdfs:Resource'],
  ['rdf:value', 'rdfs:domain', 'rdfs:Resource'],
  ['rdf:type', 'rdfs:range', 'rdfs:Class'],
  ['rdfs:domain', 'rdfs:range', 'rdfs:Class'],
  ['rdfs:range', 'rdfs:range', 'rdfs:Class'],
  ['rdfs:subPropertyOf', 'rdfs:range', 'rdf:Property'],
  ['rdfs:subClassOf', 'rdfs:range', 'rdfs:Class'],
  ['rdf:subject', 'rdfs:range', 'rdfs:Resource'],
  ['rdf:predicate', 'rdfs:range', 'rdfs:Resource'],
  ['rdf:object', 'rdfs:range', 'rdfs:Resource'],
  ['rdf:reifies', 'rdfs:range', 'rdfs:Proposition'],
  ['rdfs:member', 'rdfs:range', 'rdfs:Resource'],
  ['rdf:first', 'rdfs:range', 'rdfs:Resource'],
  ['rdf:rest', 'rdfs:range', 'rdf:List'],
  ['rdfs:seeAlso', 'rdfs:range', 'rdfs:Resource'],
  ['rdfs:isDefinedBy', 'rdfs:range', 'rdfs:Resource'],
  ['rdfs:comment', 'rdfs:range', 'rdfs:Literal'],
  ['rdfs:label', 'rdfs:range', 'rdfs:Literal'],
  ['rdf:value', 'rdfs:range', 'rdfs:Resource'],
  ['rdf:Alt', 'rdfs:subClassOf', 'rdfs:Container'],
  ['rdf:Bag', 'rdfs:subClassOf', 'rdfs:Container'],
  ['rdf:Seq', 'rdfs:subClassOf', 'rdfs:Container'],
  ['rdfs:ContainerMembershipProperty', 'rdfs:subClassOf', 'rdf:Property'],
  ['rdfs:isDefinedBy', 'rdfs:subPropertyOf', 'rdfs:seeAlso'],
  ['rdfs:Datatype', 'rdfs:subClassOf', 'rdfs:Class'],
  ['rdfs:Proposition', 'rdfs:subClassOf', 'rdfs:Resource'],
];

/**
 * Whether a term is one of `rdf:_1`, `rdf:_2`, ….
 *
 * @internal
 */
export const isMembershipProperty = (term: Term.Term): term is Term.NamedNode =>
  Term.isNamedNode(term) &&
  term.value.startsWith(RDF) &&
  /^_[1-9][0-9]*$/.test(term.value.slice(RDF.length));

/**
 * The axiomatic triples of RDF alone, less the `rdf:_n` ones.
 *
 * @internal
 */
export const rdfAxioms = (): ReadonlyArray<Term.Quad> =>
  axioms
    .filter(([, path, output]) => path === 'rdf:type' && output.startsWith('rdf:'))
    .map(
      ([text, path, output]) => new Term.Quad(iri(text), iri(path), iri(output), Term.defaultGraph),
    );

/**
 * The axiomatic triples of RDF and RDFS, less the `rdf:_n` ones.
 *
 * @internal
 */
export const rdfsAxioms = (graph: Term.Graph = Term.defaultGraph): ReadonlyArray<Term.Quad> =>
  axioms.map(([text, path, output]) => new Term.Quad(iri(text), iri(path), iri(output), graph));

/** The axioms, the `rdf:_n` axioms for the `rdf:_n` the graph uses, and rdfs1. */
const axiomQuads = (input: Dataset.Dataset, graph: Term.Graph): ReadonlyArray<Term.Quad> => {
  const used = MutableHashMap.empty<string, Term.NamedNode>();
  const datatypes = MutableHashMap.empty<string, Term.NamedNode>();
  Array.fromIterable(input).forEach((quad) => {
    [quad.subject, quad.predicate, quad.object].forEach((item) => {
      if (isMembershipProperty(item)) MutableHashMap.set(used, item.key, item);
      if (Term.isLiteral(item) && Xsd.isKnownDatatype(item.datatype.value))
        MutableHashMap.set(datatypes, item.datatype.key, item.datatype);
    });
  });
  const cmp = Array.flatMap(Array.fromIterable(MutableHashMap.values(used)), (value) => [
    new Term.Quad(value, rdf.type, rdf.Property, graph),
    new Term.Quad(value, rdf.type, rdfs.ContainerMembershipProperty, graph),
    new Term.Quad(value, rdfs.domain, rdfs.Resource, graph),
    new Term.Quad(value, rdfs.range, rdfs.Resource, graph),
  ]);
  const rdfs1 = Array.map(
    Array.fromIterable(MutableHashMap.values(datatypes)),
    (value) => new Term.Quad(value, rdf.type, rdfs.Datatype, graph),
  );
  return [...rdfsAxioms(graph), ...cmp, ...rdfs1];
};

/** What the terms of a quad are, whatever they are used for: rdf1, rdfs4a, rdfs4b and rdfs14. */
const termTypes = (quad: Term.Quad): ReadonlyArray<readonly [Term.Subject, Term.NamedNode]> => [
  [quad.predicate, rdf.Property],
  ...[quad.subject, ...Option.toArray(asSubject(quad.object))].flatMap(
    (term): ReadonlyArray<readonly [Term.Subject, Term.NamedNode]> =>
      Term.isTriple(term)
        ? [
            [term, rdfs.Resource],
            [term, rdfs.Proposition],
          ]
        : [[term, rdfs.Resource]],
  ),
];

const schemaPredicates = HashSet.make(
  rdfs.domain.value,
  rdfs.range.value,
  rdfs.subPropertyOf.value,
  rdfs.subClassOf.value,
);

/** Whether a quad can be the second premise of a rule, which the rules look up. */
const isSchema = (quad: Term.Quad): boolean => HashSet.has(schemaPredicates, quad.predicate.value);

const closeGraph = (input: Dataset.Dataset, graph: Term.Graph, full: boolean): Dataset.Dataset => {
  let ds = full ? Dataset.union(input, Dataset.fromIterable(axiomQuads(input, graph))) : input;
  const callback = (subject: Term.Subject, predicate: Term.Predicate, options: Term.Object) =>
    new Term.Quad(subject, predicate, options, graph);
  // Apply the rules until a round adds nothing. Every rule joins a quad with at most one schema
  // quad, so once the schema is settled (which is done first), only the new quads need a round.
  let schemaOnly = true;
  let quads: ReadonlyArray<Term.Quad> = globalThis.Array.from(ds).filter(isSchema);
  for (;;) {
    const round = quads;
    const added: Array<Term.Quad> = [];
    // What the rules look up is the same for every quad with the same predicate or class
    const found = MutableHashMap.empty<string, ReadonlyArray<Term.Object>>();
    const current = ds;
    const schemaOf = (term: Term.Subject, property: Term.NamedNode): ReadonlyArray<Term.Object> => {
      const key = `${property.value} ${term.key}`;
      const known = MutableHashMap.get(found, key);
      if (Option.isSome(known)) return known.value;
      const objects = Dataset.objectsOf(current, term, property, graph);
      MutableHashMap.set(found, key, objects);
      return objects;
    };
    ds = Dataset.mutate(ds, (builder) => {
      const add = (subject: Term.Subject, predicate: Term.Predicate, options: Term.Object) => {
        const quad = callback(subject, predicate, options);
        const before = builder.size();
        if (builder.add(quad).size() > before) added.push(quad);
      };
      const addFrom = (
        option: Option.Option<Term.Subject>,
        predicate: Term.Predicate,
        options: Term.Object,
      ) => {
        if (Option.isSome(option)) add(option.value, predicate, options);
      };
      round.forEach((quad) => {
        const { subject, predicate, object: options } = quad;
        const os = asSubject(options);
        if (full) termTypes(quad).forEach(([term, cls]) => add(term, rdf.type, cls));
        // rdfs2 / rdfs3
        schemaOf(predicate, rdfs.domain).forEach((data) => add(subject, rdf.type, data));
        schemaOf(predicate, rdfs.range).forEach((result) => addFrom(os, rdf.type, result));
        // rdfs7
        schemaOf(predicate, rdfs.subPropertyOf).forEach((sp) => {
          if (Term.isNamedNode(sp)) add(subject, sp, options);
        });
        if (predicate.value === rdfs.subPropertyOf.value) {
          // rdfs5
          if (Option.isSome(os))
            schemaOf(os.value, rdfs.subPropertyOf).forEach((item) =>
              add(subject, rdfs.subPropertyOf, item),
            );
        } else if (predicate.value === rdfs.subClassOf.value) {
          // rdfs11
          if (Option.isSome(os))
            schemaOf(os.value, rdfs.subClassOf).forEach((item) =>
              add(subject, rdfs.subClassOf, item),
            );
        } else if (predicate.value === rdf.type.value) {
          // rdfs9
          if (Option.isSome(os))
            schemaOf(os.value, rdfs.subClassOf).forEach((item) => add(subject, rdf.type, item));
          if (full) {
            if (options.key === rdf.Property.key) {
              // SAFETY: a subject is also a valid object.
              add(subject, rdfs.subPropertyOf, subject); // rdfs6
            }
            if (options.key === rdfs.Class.key) {
              add(subject, rdfs.subClassOf, rdfs.Resource); // rdfs8
              // SAFETY: a subject is also a valid object.
              add(subject, rdfs.subClassOf, subject); // rdfs10
            }
            if (options.key === rdfs.ContainerMembershipProperty.key)
              add(subject, rdfs.subPropertyOf, rdfs.member); // rdfs12
            if (options.key === rdfs.Datatype.key) add(subject, rdfs.subClassOf, rdfs.Literal); // rdfs13
          }
        }
      });
    });
    if (Array.isReadonlyArrayNonEmpty(added)) {
      const again = added.some(isSchema);
      quads = again ? globalThis.Array.from(ds) : added;
      if (again && schemaOnly) quads = quads.filter(isSchema);
    } else if (schemaOnly) {
      schemaOnly = false;
      quads = globalThis.Array.from(ds);
    } else break;
  }
  return ds;
};

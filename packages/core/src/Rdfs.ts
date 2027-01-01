/**
 * RDF Schema: class and property hierarchies, and RDFS entailment.
 *
 * @since 0.1.0
 */
import * as Dataset from './Dataset.ts';
import * as Term from './Term.ts';
import { RowTable, TermIds } from './internal/quadIndex.ts';
import { rdf, rdfs } from './Vocab.ts';
import * as Array from 'effect/Array';
import * as MutableHashMap from 'effect/MutableHashMap';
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

/** The predicates the rules look up, each in the quad that is a rule's second premise. */
const schemaPredicates = [
  rdfs.domain.value,
  rdfs.range.value,
  rdfs.subPropertyOf.value,
  rdfs.subClassOf.value,
] as const;

/** A term, with its number. */
interface Numbered<T extends Term.Term> {
  readonly term: T;
  readonly id: number;
}

/** The quads of one graph known so far, by term number, and the rules that add to them. */
class Closure {
  /** In the order added. A rule's conclusions are added while the quads before them are read. */
  readonly quads: Array<Term.Quad> = [];
  /** Whether a quad was added that the rules look up, so quads already read need reading again. */
  hasNewSchema = false;
  private readonly rows: RowTable;
  private readonly ids = new TermIds();
  /** The objects of each schema predicate, by subject. */
  private readonly schema = new Map<number, Map<number, Array<Numbered<Term.Object>>>>();
  private readonly graph: Term.Graph;
  private readonly full: boolean;
  private readonly type = this.number(rdf.type);
  private readonly domain = this.number(rdfs.domain);
  private readonly range = this.number(rdfs.range);
  private readonly subPropertyOf = this.number(rdfs.subPropertyOf);
  private readonly subClassOf = this.number(rdfs.subClassOf);
  private readonly resource = this.number(rdfs.Resource);

  constructor(given: ReadonlyArray<Term.Quad>, graph: Term.Graph, full: boolean) {
    this.graph = graph;
    this.full = full;
    this.rows = new RowTable(given.length * 2);
    for (const predicate of schemaPredicates) {
      this.schema.set(this.ids.add(Term.namedNode(predicate)), new Map());
    }
    for (const quad of given) {
      this.add(
        this.number(quad.subject),
        this.number(quad.predicate),
        this.number(quad.object),
        quad,
      );
    }
  }

  private number<T extends Term.Term>(term: T): Numbered<T> {
    return { term, id: this.ids.add(term) };
  }

  /** Adds a quad (`known`, if it is made already) unless it is there. */
  private add(
    subject: Numbered<Term.Subject>,
    predicate: Numbered<Term.Predicate>,
    object: Numbered<Term.Object>,
    known?: Term.Quad,
  ): void {
    if (!this.rows.add(subject.id, predicate.id, object.id, 0)) return;
    this.quads.push(known ?? new Term.Quad(subject.term, predicate.term, object.term, this.graph));
    const bySubject = this.schema.get(predicate.id);
    if (bySubject === undefined) return;
    // `x subClassOf x` and `x subPropertyOf x` lead to nothing new
    if (
      subject.id === object.id &&
      predicate.id !== this.domain.id &&
      predicate.id !== this.range.id
    ) {
      return;
    }
    const objects = bySubject.get(subject.id);
    if (objects === undefined) bySubject.set(subject.id, [object]);
    else objects.push(object);
    this.hasNewSchema = true;
  }

  /** The objects of a schema predicate for a subject, as they are now. */
  private objects(
    subject: Numbered<Term.Term>,
    predicate: Numbered<Term.NamedNode>,
  ): ReadonlyArray<Numbered<Term.Object>> {
    // Copied, as the rules add to what they read
    return this.schema.get(predicate.id)?.get(subject.id)?.slice() ?? [];
  }

  /** Whether a quad is one the rules look up. */
  isSchema(row: number): boolean {
    return this.schema.has(this.rows.at(1, row));
  }

  /** Adds what follows from a quad, with the schema as it is. */
  read(row: number): void {
    const quad = this.quads[row];
    if (quad === undefined) return;
    const subject = { term: quad.subject, id: this.rows.at(0, row) };
    const predicate = { term: quad.predicate, id: this.rows.at(1, row) };
    const object = { term: quad.object, id: this.rows.at(2, row) };
    if (this.full) this.addTermTypes(quad);
    // rdfs2
    for (const cls of this.objects(predicate, this.domain)) this.add(subject, this.type, cls);
    // rdfs7
    for (const { term, id } of this.objects(predicate, this.subPropertyOf)) {
      if (Term.isNamedNode(term)) this.add(subject, { term, id }, object);
    }
    if (Term.isLiteral(quad.object)) return;
    const resource = { term: quad.object, id: object.id };
    // rdfs3
    for (const cls of this.objects(predicate, this.range)) this.add(resource, this.type, cls);
    this.readHierarchy(subject, predicate, resource);
  }

  /** Adds what follows from a class, a property or an instance of a class. */
  private readHierarchy(
    subject: Numbered<Term.Subject>,
    predicate: Numbered<Term.NamedNode>,
    resource: Numbered<Term.Subject>,
  ): void {
    if (predicate.id === this.subPropertyOf.id) {
      // rdfs5
      for (const property of this.objects(resource, this.subPropertyOf)) {
        this.add(subject, this.subPropertyOf, property);
      }
    } else if (predicate.id === this.subClassOf.id) {
      // rdfs11
      for (const cls of this.objects(resource, this.subClassOf)) {
        this.add(subject, this.subClassOf, cls);
      }
    } else if (predicate.id === this.type.id) {
      // rdfs9
      for (const cls of this.objects(resource, this.subClassOf)) this.add(subject, this.type, cls);
      if (this.full) this.addAboutInstance(subject, resource.term);
    }
  }

  /** What the terms of a quad are, whatever they are used for: rdf1, rdfs4a, rdfs4b and rdfs14. */
  private addTermTypes({ subject, predicate, object }: Term.Quad): void {
    this.add(this.number(predicate), this.type, this.number(rdf.Property));
    for (const term of Term.isLiteral(object) ? [subject] : [subject, object]) {
      const numbered = this.number(term);
      this.add(numbered, this.type, this.resource);
      if (Term.isTriple(term)) this.add(numbered, this.type, this.number(rdfs.Proposition));
    }
  }

  /** What follows from a term being an instance of one of RDFS's own classes. */
  private addAboutInstance(subject: Numbered<Term.Subject>, cls: Term.Subject): void {
    if (!Term.isNamedNode(cls)) return;
    if (cls.value === rdf.Property.value) {
      this.add(subject, this.subPropertyOf, subject); // rdfs6
    } else if (cls.value === rdfs.Class.value) {
      this.add(subject, this.subClassOf, this.resource); // rdfs8
      this.add(subject, this.subClassOf, subject); // rdfs10
    } else if (cls.value === rdfs.ContainerMembershipProperty.value) {
      this.add(subject, this.subPropertyOf, this.number(rdfs.member)); // rdfs12
    } else if (cls.value === rdfs.Datatype.value) {
      this.add(subject, this.subClassOf, this.number(rdfs.Literal)); // rdfs13
    }
  }
}

const closeGraph = (input: Dataset.Dataset, graph: Term.Graph, full: boolean): Dataset.Dataset => {
  const given = Dataset.toArray(input);
  const found = new Closure(full ? [...given, ...axiomQuads(input, graph)] : given, graph, full);
  // Every rule joins a quad with at most one schema quad. So the schema is settled first, and
  // then reading each quad once, those added on the way included, is enough unless it grows.
  for (const schemaOnly of [true, false]) {
    do {
      found.hasNewSchema = false;
      for (let row = 0; row < found.quads.length; row++) {
        if (!schemaOnly || found.isSchema(row)) found.read(row);
      }
    } while (found.hasNewSchema);
  }
  return Dataset.fromDistinct(found.quads);
};

/**
 * The OWL 2 mapping from RDF graphs to the structural specification. It is
 * lenient where RDF in the wild is: it needs no ontology header and no
 * declarations (what an undeclared property relates tells its kind), it takes
 * any integer datatype for a cardinality, and it reads the OWL 1 forms.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Iterable from 'effect/Iterable';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Dataset from '../../Dataset.ts';
import * as Datatypes from '../../internal/datatypes.ts';
import * as Term from '../../Term.ts';
import { owl, rdf, rdfs, xsd } from '../../Vocab.ts';
import { Axiom, type Characteristic, type EntityKind } from '../Axiom.ts';
import {
  type Bound,
  ClassExpression,
  type Individual,
  type ObjectProperty,
} from '../ClassExpression.ts';
import { DataRange, type Facet } from '../DataRange.ts';

/**
 * Why a graph could not be read.
 *
 * @internal
 */
export interface Problem {
  readonly message: string;
  readonly node: Term.Term;
}

/**
 * What the reader made of a graph.
 *
 * @internal
 */
export interface Reading {
  readonly axioms: ReadonlyArray<Axiom>;
  readonly ignored: ReadonlyArray<Term.Quad>;
  readonly problems: ReadonlyArray<Problem>;
}

/** The kinds of property an IRI may name, when something outside the graph says. */
type PropertyKind = 'ObjectProperty' | 'DataProperty' | 'AnnotationProperty';

/**
 * What is known about an IRI from outside the graph.
 *
 * @internal
 */
export type KindsOf = (iri: string) => ReadonlySet<EntityKind>;

const THING = ClassExpression.Class({ iri: owl.Thing });
const LITERAL = DataRange.Datatype({ iri: rdfs.Literal });

/** Expressions nested deeper than this are a problem, not a stack overflow. */
const MAX_DEPTH = 500;

const datatypeIris: ReadonlySet<string> = new Set([
  ...Datatypes.supported.map((datatype) => datatype.value),
  rdfs.Literal.value,
  rdf.PlainLiteral.value,
  rdf.XMLLiteral.value,
  rdf.HTML.value,
  owl.real.value,
  owl.rational.value,
]);

const declaredBy: ReadonlyMap<string, EntityKind> = new Map<string, EntityKind>([
  [owl.Class.value, 'Class'],
  [rdfs.Class.value, 'Class'],
  [owl.ObjectProperty.value, 'ObjectProperty'],
  [owl.DatatypeProperty.value, 'DataProperty'],
  [owl.AnnotationProperty.value, 'AnnotationProperty'],
  [owl.OntologyProperty.value, 'AnnotationProperty'],
  [rdfs.Datatype.value, 'Datatype'],
  [owl.NamedIndividual.value, 'NamedIndividual'],
]);

const characteristics: ReadonlyMap<string, Characteristic> = new Map<string, Characteristic>([
  [owl.FunctionalProperty.value, 'Functional'],
  [owl.InverseFunctionalProperty.value, 'InverseFunctional'],
  [owl.ReflexiveProperty.value, 'Reflexive'],
  [owl.IrreflexiveProperty.value, 'Irreflexive'],
  [owl.SymmetricProperty.value, 'Symmetric'],
  [owl.AsymmetricProperty.value, 'Asymmetric'],
  [owl.TransitiveProperty.value, 'Transitive'],
]);

/** Classes whose instances are syntax or annotations, so that typing something with them states nothing. */
const syntacticTypes: ReadonlySet<string> = new Set(
  [
    owl.Ontology,
    owl.Restriction,
    owl.DataRange,
    owl.DeprecatedClass,
    owl.DeprecatedProperty,
    owl.Axiom,
    owl.Annotation,
    rdf.Property,
    rdf.List,
    rdf.Statement,
  ].map((iri) => iri.value),
);

const annotationProperties: ReadonlySet<string> = new Set(
  [
    rdfs.label,
    rdfs.comment,
    rdfs.seeAlso,
    rdfs.isDefinedBy,
    owl.versionInfo,
    owl.deprecated,
    owl.priorVersion,
    owl.backwardCompatibleWith,
    owl.incompatibleWith,
    owl.imports,
    owl.versionIRI,
  ].map((iri) => iri.value),
);

/** Predicates that describe an expression or an n-ary axiom, read from its node. */
const structural: ReadonlySet<string> = new Set(
  [
    rdf.first,
    rdf.rest,
    owl.onProperty,
    owl.onProperties,
    owl.someValuesFrom,
    owl.allValuesFrom,
    owl.hasValue,
    owl.hasSelf,
    owl.cardinality,
    owl.minCardinality,
    owl.maxCardinality,
    owl.qualifiedCardinality,
    owl.minQualifiedCardinality,
    owl.maxQualifiedCardinality,
    owl.onClass,
    owl.onDataRange,
    owl.onDatatype,
    owl.withRestrictions,
    owl.datatypeComplementOf,
    owl.members,
    owl.distinctMembers,
    owl.sourceIndividual,
    owl.targetIndividual,
    owl.targetValue,
    owl.assertionProperty,
    owl.annotatedProperty,
    owl.annotatedSource,
    owl.annotatedTarget,
  ].map((iri) => iri.value),
);

/** The predicates that define an expression by its parts. */
const booleans = [
  owl.intersectionOf,
  owl.unionOf,
  owl.complementOf,
  owl.oneOf,
  owl.datatypeComplementOf,
  owl.withRestrictions,
];

/** What only a restriction of an object property has (or of a data property, if a data range). */
const objectFillers = [
  owl.someValuesFrom,
  owl.allValuesFrom,
  owl.hasValue,
  owl.hasSelf,
  owl.onClass,
];

const isReserved = (iri: string): boolean =>
  iri.startsWith(owl.base) || iri.startsWith(rdfs.base) || iri.startsWith(rdf.base);

const isIndividual = (term: Term.Object): term is Individual => Term.isResource(term);

const NO_KINDS: ReadonlySet<EntityKind> = new Set();

const NON_NEGATIVE = /^\+?\d{1,15}$/;

/** Reads one graph (the default graph of `source`). */
class Reader {
  readonly axioms: Array<Axiom> = [];
  readonly ignored: Array<Term.Quad> = [];
  readonly problems: Array<Problem> = [];
  readonly kinds = new Map<string, Set<EntityKind>>();
  readonly source: Dataset.Dataset;
  readonly known: KindsOf;
  depth = 0;

  constructor(source: Dataset.Dataset, known: KindsOf) {
    this.source = source;
    this.known = known;
  }

  problem(message: string, node: Term.Term): void {
    this.problems.push({ message, node });
  }

  objects(subject: Term.Subject, predicate: Term.NamedNode): ReadonlyArray<Term.Object> {
    return Dataset.objectsOf(this.source, subject, predicate);
  }

  object(subject: Term.Subject, predicate: Term.NamedNode): Option.Option<Term.Object> {
    return Dataset.objectOf(this.source, subject, predicate);
  }

  matching(predicate: Term.NamedNode): ReadonlyArray<Term.Quad> {
    return Dataset.match(this.source, { predicate });
  }

  // ---------------------------------------------------------------------------
  // Kinds
  // ---------------------------------------------------------------------------

  hasKind(iri: string, kind: EntityKind): boolean {
    return this.kinds.get(iri)?.has(kind) === true || this.known(iri).has(kind);
  }

  addKind(iri: string, kind: EntityKind): boolean {
    if (this.hasKind(iri, kind)) return false;
    const kinds = this.kinds.get(iri);
    if (kinds === undefined) this.kinds.set(iri, new Set([kind]));
    else kinds.add(kind);
    return true;
  }

  hasPropertyKind(iri: string): boolean {
    return (
      this.hasKind(iri, 'ObjectProperty') ||
      this.hasKind(iri, 'DataProperty') ||
      this.hasKind(iri, 'AnnotationProperty')
    );
  }

  /** The kinds of the graph's own declarations, then of the undeclared properties from their use. */
  readKinds(): void {
    this.matching(rdf.type).forEach(({ subject, object }) => {
      if (!Term.isNamedNode(subject) || !Term.isNamedNode(object)) return;
      const kind = declaredBy.get(object.value);
      if (kind !== undefined) this.addKind(subject.value, kind);
      const characteristic = characteristics.get(object.value);
      if (characteristic !== undefined && characteristic !== 'Functional')
        this.addKind(subject.value, 'ObjectProperty');
    });
    const undeclared: Array<readonly [string, PropertyKind]> = [];
    const guess = (property: Term.Term, kind: PropertyKind): void => {
      if (Term.isNamedNode(property) && !this.hasPropertyKind(property.value))
        undeclared.push([property.value, kind]);
    };
    this.matching(owl.inverseOf).forEach(({ subject, object }) => {
      guess(subject, 'ObjectProperty');
      guess(object, 'ObjectProperty');
    });
    const restricted = this.matching(owl.onProperty);
    restricted.forEach(({ subject, object }) => {
      if (this.restrictsData(subject)) guess(object, 'DataProperty');
      else if (objectFillers.some((filler) => Option.isSome(this.object(subject, filler))))
        guess(object, 'ObjectProperty');
    });
    this.matching(rdfs.range).forEach(({ subject, object }) =>
      guess(subject, this.isDataRange(object) ? 'DataProperty' : 'ObjectProperty'),
    );
    Dataset.predicates(this.source).forEach((predicate) => {
      if (isReserved(predicate.value) || this.hasPropertyKind(predicate.value)) return;
      this.matching(predicate).forEach(({ object }) =>
        guess(predicate, Term.isLiteral(object) ? 'DataProperty' : 'ObjectProperty'),
      );
    });
    undeclared.forEach(([iri, kind]) => this.addKind(iri, kind));
    this.spreadKinds();
    // Nothing tells the kind of what is left: only a count restricts it.
    restricted.forEach(({ object }) => {
      if (Term.isNamedNode(object) && !this.hasPropertyKind(object.value))
        this.addKind(object.value, 'ObjectProperty');
    });
  }

  /** A property related to one of a known kind has that kind. */
  spreadKinds(): void {
    const links = [rdfs.subPropertyOf, owl.equivalentProperty, owl.propertyDisjointWith].flatMap(
      (predicate) => this.matching(predicate),
    );
    const spread = (from: Term.Term, to: Term.Term): boolean => {
      if (!Term.isNamedNode(from) || !Term.isNamedNode(to) || this.hasPropertyKind(to.value))
        return false;
      return (['ObjectProperty', 'DataProperty', 'AnnotationProperty'] as const).some(
        (kind) => this.hasKind(from.value, kind) && this.addKind(to.value, kind),
      );
    };
    for (;;) {
      const changed = links.filter(
        ({ subject, object }) => spread(subject, object) || spread(object, subject),
      );
      if (Array.isReadonlyArrayEmpty(changed)) break;
    }
  }

  restrictsData(node: Term.Subject): boolean {
    return (
      Option.isSome(this.object(node, owl.onDataRange)) ||
      Option.exists(this.object(node, owl.hasValue), Term.isLiteral) ||
      [owl.someValuesFrom, owl.allValuesFrom].some((predicate) =>
        Option.exists(this.object(node, predicate), (filler) => this.isDataRange(filler)),
      )
    );
  }

  isDataRange(term: Term.Object): boolean {
    let node = term;
    for (let step = 0; step < MAX_DEPTH; step++) {
      if (Term.isNamedNode(node)) return this.isDatatype(node);
      if (!Term.isBlankNode(node)) return false;
      if (this.isStatedDataRange(node)) return true;
      // Otherwise it is one if what it is made of is.
      const first = this.firstPart(node);
      if (Option.isNone(first)) return false;
      if (Term.isLiteral(first.value)) return true;
      if (Option.isSome(this.object(node, owl.oneOf))) return false;
      node = first.value;
    }
    return false;
  }

  isDatatype({ value }: Term.NamedNode): boolean {
    return datatypeIris.has(value) || value.startsWith(xsd.base) || this.hasKind(value, 'Datatype');
  }

  isStatedDataRange(node: Term.BlankNode): boolean {
    return (
      this.objects(node, rdf.type).some(
        ({ key }) => key === rdfs.Datatype.key || key === owl.DataRange.key,
      ) ||
      [owl.onDatatype, owl.datatypeComplementOf].some((predicate) =>
        Option.isSome(this.object(node, predicate)),
      )
    );
  }

  /** The first of the operands or members that an expression lists. */
  firstPart(node: Term.BlankNode): Option.Option<Term.Object> {
    const lists = [owl.oneOf, owl.intersectionOf, owl.unionOf].flatMap((predicate) =>
      this.objects(node, predicate),
    );
    return Option.flatMap(Array.findFirst(lists, Term.isSubject), (list) =>
      this.object(list, rdf.first),
    );
  }

  // ---------------------------------------------------------------------------
  // Expressions
  // ---------------------------------------------------------------------------

  list(head: Term.Object): ReadonlyArray<Term.Object> {
    return Option.getOrElse(Dataset.list(this.source, head), () => {
      this.problem('A list is malformed', head);
      return [];
    });
  }

  /** Reads a nested expression, unless it nests too deeply (as one that contains itself does). */
  nested<A>(node: Term.Term, read: () => A, otherwise: A): A {
    if (this.depth >= MAX_DEPTH) {
      if (Array.isReadonlyArrayEmpty(this.problems))
        this.problem('An expression contains itself, or nests too deeply', node);
      return otherwise;
    }
    this.depth++;
    const result = read();
    this.depth--;
    return result;
  }

  classes(terms: ReadonlyArray<Term.Object>): ReadonlyArray<ClassExpression> {
    return terms.map((term) => this.classExpression(term));
  }

  classExpression(term: Term.Object): ClassExpression {
    if (Term.isNamedNode(term))
      return term.value === rdfs.Resource.value ? THING : ClassExpression.Class({ iri: term });
    if (!Term.isBlankNode(term)) {
      this.problem('Not a class expression', term);
      return THING;
    }
    return this.nested(
      term,
      () => {
        const parts = this.classParts(term);
        const [first] = parts;
        if (first === undefined) {
          this.problem('A blank node is used as a class but describes none', term);
          return THING;
        }
        return parts.length === 1
          ? first
          : ClassExpression.ObjectIntersectionOf({ operands: parts });
      },
      THING,
    );
  }

  /** The expressions a node describes: one in OWL 2, but nothing stops a graph from giving more. */
  classParts(node: Individual): ReadonlyArray<ClassExpression> {
    return [
      ...this.objects(node, owl.intersectionOf).map((list) =>
        ClassExpression.ObjectIntersectionOf({ operands: this.classes(this.list(list)) }),
      ),
      ...this.objects(node, owl.unionOf).map((list) =>
        ClassExpression.ObjectUnionOf({ operands: this.classes(this.list(list)) }),
      ),
      ...this.objects(node, owl.complementOf).map((operand) =>
        ClassExpression.ObjectComplementOf({ operand: this.classExpression(operand) }),
      ),
      ...this.objects(node, owl.oneOf).map((list) =>
        ClassExpression.ObjectOneOf({ individuals: this.individuals(this.list(list)) }),
      ),
      ...this.objects(node, owl.onProperty).flatMap((property) =>
        this.restrictions(node, property),
      ),
    ];
  }

  restrictions(node: Individual, property: Term.Object): ReadonlyArray<ClassExpression> {
    if (!isIndividual(property)) {
      this.problem('Not a property', property);
      return [];
    }
    const isData =
      Term.isNamedNode(property) &&
      (this.hasKind(property.value, 'ObjectProperty')
        ? this.hasKind(property.value, 'DataProperty') && this.restrictsData(node)
        : this.hasKind(property.value, 'DataProperty') || this.restrictsData(node));
    const found = isData
      ? this.dataRestrictions(node, property)
      : this.objectRestrictions(node, this.objectProperty(property));
    if (Array.isReadonlyArrayEmpty(found))
      this.problem('A restriction does not say what it restricts the property to', node);
    return found;
  }

  objectRestrictions(node: Individual, property: ObjectProperty): ReadonlyArray<ClassExpression> {
    const filler = Option.match(this.object(node, owl.onClass), {
      onNone: () => THING,
      onSome: (term) => this.classExpression(term),
    });
    return [
      ...this.objects(node, owl.someValuesFrom).map((term) =>
        ClassExpression.ObjectSomeValuesFrom({ property, filler: this.classExpression(term) }),
      ),
      ...this.objects(node, owl.allValuesFrom).map((term) =>
        ClassExpression.ObjectAllValuesFrom({ property, filler: this.classExpression(term) }),
      ),
      ...this.individuals(this.objects(node, owl.hasValue)).map((individual) =>
        ClassExpression.ObjectHasValue({ property, individual }),
      ),
      ...Array.filter(this.objects(node, owl.hasSelf), Term.isLiteral)
        .filter((value) => value.value === 'true' || value.value === '1')
        .map(() => ClassExpression.ObjectHasSelf({ property })),
      ...this.cardinalities(node).map(({ bound, cardinality, qualified }) =>
        ClassExpression.ObjectCardinality({
          bound,
          cardinality,
          property,
          filler: qualified ? filler : THING,
        }),
      ),
    ];
  }

  dataRestrictions(node: Individual, property: Term.NamedNode): ReadonlyArray<ClassExpression> {
    const range = Option.match(this.object(node, owl.onDataRange), {
      onNone: () => LITERAL,
      onSome: (term) => this.dataRange(term),
    });
    return [
      ...this.objects(node, owl.someValuesFrom).map((term) =>
        ClassExpression.DataSomeValuesFrom({ property, range: this.dataRange(term) }),
      ),
      ...this.objects(node, owl.allValuesFrom).map((term) =>
        ClassExpression.DataAllValuesFrom({ property, range: this.dataRange(term) }),
      ),
      ...this.literals(this.objects(node, owl.hasValue)).map((value) =>
        ClassExpression.DataHasValue({ property, value }),
      ),
      ...this.cardinalities(node).map(({ bound, cardinality, qualified }) =>
        ClassExpression.DataCardinality({
          bound,
          cardinality,
          property,
          range: qualified ? range : LITERAL,
        }),
      ),
    ];
  }

  cardinalities(node: Individual) {
    return (
      [
        [owl.minCardinality, 'Min', false],
        [owl.maxCardinality, 'Max', false],
        [owl.cardinality, 'Exact', false],
        [owl.minQualifiedCardinality, 'Min', true],
        [owl.maxQualifiedCardinality, 'Max', true],
        [owl.qualifiedCardinality, 'Exact', true],
      ] satisfies ReadonlyArray<readonly [Term.NamedNode, Bound, boolean]>
    ).flatMap(([predicate, bound, qualified]) =>
      this.objects(node, predicate).flatMap((value) => {
        if (Term.isLiteral(value) && NON_NEGATIVE.test(value.value))
          return [{ bound, qualified, cardinality: Number(value.value) }];
        this.problem('A cardinality is not a non-negative integer', value);
        return [];
      }),
    );
  }

  individuals(terms: ReadonlyArray<Term.Object>): ReadonlyArray<Individual> {
    return terms.flatMap((term) => {
      if (isIndividual(term)) return [term];
      this.problem('Not an individual', term);
      return [];
    });
  }

  literals(terms: ReadonlyArray<Term.Object>): ReadonlyArray<Term.Literal> {
    return terms.flatMap((term) => {
      if (Term.isLiteral(term)) return [term];
      this.problem('Not a literal', term);
      return [];
    });
  }

  dataRange(term: Term.Object): DataRange {
    if (Term.isNamedNode(term)) return DataRange.Datatype({ iri: term });
    if (!Term.isBlankNode(term)) {
      this.problem('Not a data range', term);
      return LITERAL;
    }
    return this.nested(
      term,
      () => {
        const [first, second] = this.rangeParts(term);
        if (first !== undefined && second === undefined) return first;
        this.problem('A blank node is used as a data range but does not describe one', term);
        return LITERAL;
      },
      LITERAL,
    );
  }

  rangeParts(node: Individual): ReadonlyArray<DataRange> {
    const ranges = (list: Term.Object) => this.list(list).map((term) => this.dataRange(term));
    return [
      ...this.objects(node, owl.intersectionOf).map((list) =>
        DataRange.DataIntersectionOf({ operands: ranges(list) }),
      ),
      ...this.objects(node, owl.unionOf).map((list) =>
        DataRange.DataUnionOf({ operands: ranges(list) }),
      ),
      ...[
        ...this.objects(node, owl.datatypeComplementOf),
        ...this.objects(node, owl.complementOf),
      ].map((operand) => DataRange.DataComplementOf({ operand: this.dataRange(operand) })),
      ...this.objects(node, owl.oneOf).map((list) =>
        DataRange.DataOneOf({ values: this.literals(this.list(list)) }),
      ),
      ...Array.filter(this.objects(node, owl.onDatatype), Term.isNamedNode).map((datatype) =>
        DataRange.DatatypeRestriction({
          datatype,
          facets: this.objects(node, owl.withRestrictions).flatMap((list) =>
            this.list(list).flatMap((entry) => this.facets(entry)),
          ),
        }),
      ),
    ];
  }

  facets(node: Term.Object): ReadonlyArray<Facet> {
    const facets = Term.isSubject(node)
      ? Dataset.match(this.source, { subject: node }).flatMap(({ predicate, object }) =>
          Term.isLiteral(object) ? [{ facet: predicate, value: object }] : [],
        )
      : [];
    if (Array.isReadonlyArrayEmpty(facets)) this.problem('Not a facet', node);
    return facets;
  }

  objectProperty(term: Term.Object): ObjectProperty {
    let node = term;
    let inverse = false;
    for (let step = 0; step < MAX_DEPTH; step++) {
      if (Term.isNamedNode(node)) return { iri: node, inverse };
      const next: Option.Option<Term.Object> = Term.isBlankNode(node)
        ? this.object(node, owl.inverseOf)
        : Option.none();
      if (Option.isNone(next)) break;
      node = next.value;
      inverse = !inverse;
    }
    this.problem('Not an object property', term);
    return { iri: owl.topObjectProperty, inverse: false };
  }

  dataProperty(term: Term.Object): Term.NamedNode {
    if (Term.isNamedNode(term)) return term;
    this.problem('Not a data property', term);
    return owl.topDataProperty;
  }

  // ---------------------------------------------------------------------------
  // Axioms
  // ---------------------------------------------------------------------------

  /** Whether an axiom about these properties is about object, data or annotation properties. */
  propertyKinds(terms: ReadonlyArray<Term.Object>): ReadonlySet<EntityKind> {
    if (terms.some(Term.isBlankNode)) return new Set<EntityKind>(['ObjectProperty']);
    const kinds = new Set<EntityKind>();
    (['ObjectProperty', 'DataProperty', 'AnnotationProperty'] as const).forEach((kind) => {
      if (terms.some((term) => Term.isNamedNode(term) && this.hasKind(term.value, kind)))
        kinds.add(kind);
    });
    return kinds.size === 0 ? new Set<EntityKind>(['ObjectProperty']) : kinds;
  }

  /** States an axiom about properties once for each kind they have. */
  propertyAxiom(
    terms: ReadonlyArray<Term.Object>,
    object: (properties: ReadonlyArray<ObjectProperty>) => Axiom,
    data: (properties: ReadonlyArray<Term.NamedNode>) => Axiom,
  ): void {
    const kinds = this.propertyKinds(terms);
    if (kinds.has('ObjectProperty'))
      this.axioms.push(object(terms.map((term) => this.objectProperty(term))));
    if (kinds.has('DataProperty'))
      this.axioms.push(data(terms.map((term) => this.dataProperty(term))));
  }

  read(): Reading {
    this.readKinds();
    this.kinds.forEach((kinds, iri) =>
      kinds.forEach((kind) =>
        this.axioms.push(Axiom.Declaration({ kind, iri: Term.namedNode(iri) })),
      ),
    );
    Iterable.forEach(this.source, (quad) => this.quad(quad));
    // `owl:oneOf` and the like on a named class define it, as OWL 1 wrote it.
    const defined = new Map(
      booleans
        .flatMap((predicate) => this.matching(predicate))
        .flatMap(({ subject }) => (Term.isNamedNode(subject) ? [[subject.value, subject]] : [])),
    );
    defined.forEach((iri) => {
      if (this.isDataRange(iri))
        this.rangeParts(iri).forEach((range) =>
          this.axioms.push(Axiom.DatatypeDefinition({ iri, range })),
        );
      else
        this.classParts(iri).forEach((part) =>
          this.axioms.push(
            Axiom.EquivalentClasses({ classes: [ClassExpression.Class({ iri }), part] }),
          ),
        );
    });
    return { axioms: this.axioms, ignored: this.ignored, problems: this.problems };
  }

  quad(quad: Term.Quad): void {
    const predicate = quad.predicate.value;
    if (Term.isTriple(quad.subject) || Term.isTriple(quad.object)) this.ignored.push(quad);
    else if (predicate === rdf.type.value) this.typing(quad, quad.subject, quad.object);
    else if (!isReserved(predicate)) this.assertion(quad, quad.subject, quad.object);
    else if (structural.has(predicate) || annotationProperties.has(predicate)) return;
    else if (booleans.some((iri) => iri.value === predicate)) return;
    else this.builtIn(quad, quad.subject, quad.object);
  }

  assertion(
    quad: Term.Quad,
    subject: Individual,
    object: Term.NamedNode | Term.BlankNode | Term.Literal,
  ): void {
    const iri = quad.predicate;
    if (Term.isLiteral(object) && this.hasKind(iri.value, 'DataProperty'))
      this.axioms.push(
        Axiom.DataPropertyAssertion({ negative: false, property: iri, subject, value: object }),
      );
    else if (!Term.isLiteral(object) && this.hasKind(iri.value, 'ObjectProperty'))
      this.axioms.push(
        Axiom.ObjectPropertyAssertion({
          negative: false,
          property: { iri, inverse: false },
          subject,
          object,
        }),
      );
    else if (!this.hasKind(iri.value, 'AnnotationProperty')) this.ignored.push(quad);
  }

  typing(quad: Term.Quad, subject: Individual, type: Term.Object): void {
    if (!Term.isNamedNode(type)) {
      if (Term.isLiteral(type)) this.ignored.push(quad);
      else
        this.axioms.push(
          Axiom.ClassAssertion({ type: this.classExpression(type), individual: subject }),
        );
      return;
    }
    const characteristic = characteristics.get(type.value);
    if (characteristic !== undefined) this.characteristic(subject, characteristic);
    else if (declaredBy.has(type.value) || syntacticTypes.has(type.value)) return;
    else if (type.value === owl.AllDifferent.value)
      this.axioms.push(
        Axiom.DifferentIndividuals({ individuals: this.individuals(this.members(subject)) }),
      );
    else if (type.value === owl.AllDisjointClasses.value)
      this.axioms.push(Axiom.DisjointClasses({ classes: this.classes(this.members(subject)) }));
    else if (type.value === owl.AllDisjointProperties.value) this.disjoint(this.members(subject));
    else if (type.value === owl.NegativePropertyAssertion.value) this.negative(subject);
    else if (
      isReserved(type.value) &&
      type.value !== owl.Thing.value &&
      type.value !== owl.Nothing.value &&
      type.value !== rdfs.Resource.value
    )
      this.ignored.push(quad);
    else
      this.axioms.push(
        Axiom.ClassAssertion({ type: this.classExpression(type), individual: subject }),
      );
  }

  characteristic(subject: Individual, characteristic: Characteristic): void {
    const kinds =
      characteristic === 'Functional'
        ? this.propertyKinds([subject])
        : new Set<EntityKind>(['ObjectProperty']);
    if (kinds.has('ObjectProperty'))
      this.axioms.push(
        Axiom.ObjectPropertyCharacteristic({
          characteristic,
          property: this.objectProperty(subject),
        }),
      );
    if (kinds.has('DataProperty'))
      this.axioms.push(Axiom.FunctionalDataProperty({ property: this.dataProperty(subject) }));
  }

  members(node: Individual): ReadonlyArray<Term.Object> {
    return [...this.objects(node, owl.members), ...this.objects(node, owl.distinctMembers)].flatMap(
      (list) => this.list(list),
    );
  }

  disjoint(terms: ReadonlyArray<Term.Object>): void {
    this.propertyAxiom(
      terms,
      (properties) => Axiom.DisjointObjectProperties({ properties }),
      (properties) => Axiom.DisjointDataProperties({ properties }),
    );
  }

  negative(node: Individual): void {
    const subject = Option.filter(this.object(node, owl.sourceIndividual), isIndividual);
    const property = this.object(node, owl.assertionProperty);
    const object = Option.filter(this.object(node, owl.targetIndividual), isIndividual);
    const value = Option.filter(this.object(node, owl.targetValue), Term.isLiteral);
    if (Option.isSome(subject) && Option.isSome(property) && Option.isSome(object))
      this.axioms.push(
        Axiom.ObjectPropertyAssertion({
          negative: true,
          property: this.objectProperty(property.value),
          subject: subject.value,
          object: object.value,
        }),
      );
    else if (Option.isSome(subject) && Option.isSome(property) && Option.isSome(value))
      this.axioms.push(
        Axiom.DataPropertyAssertion({
          negative: true,
          property: this.dataProperty(property.value),
          subject: subject.value,
          value: value.value,
        }),
      );
    else this.problem('A negative property assertion lacks a part', node);
  }

  /** A triple whose predicate the RDFS or OWL vocabulary defines. */
  builtIn(quad: Term.Quad, subject: Individual, object: Term.Object): void {
    const state = (axiom: Axiom): void => {
      this.axioms.push(axiom);
    };
    Match.value(quad.predicate.value).pipe(
      Match.when(rdfs.subClassOf.value, () =>
        state(
          Axiom.SubClassOf({
            subClass: this.classExpression(subject),
            superClass: this.classExpression(object),
          }),
        ),
      ),
      Match.when(owl.equivalentClass.value, () => this.equivalentClass(subject, object)),
      Match.when(owl.disjointWith.value, () =>
        state(Axiom.DisjointClasses({ classes: this.classes([subject, object]) })),
      ),
      Match.when(owl.disjointUnionOf.value, () => {
        if (Term.isNamedNode(subject))
          state(Axiom.DisjointUnion({ iri: subject, classes: this.classes(this.list(object)) }));
        else this.problem('Only a named class can be a disjoint union', subject);
      }),
      Match.when(owl.hasKey.value, () => this.hasKey(subject, object)),
      Match.when(rdfs.subPropertyOf.value, () =>
        this.propertyAxiom(
          [subject, object],
          ([sub, sup]) =>
            Axiom.SubObjectPropertyOf({
              chain: Array.fromNullishOr(sub),
              superProperty: sup ?? { iri: owl.topObjectProperty, inverse: false },
            }),
          ([sub, sup]) =>
            Axiom.SubDataPropertyOf({
              subProperty: sub ?? owl.bottomDataProperty,
              superProperty: sup ?? owl.topDataProperty,
            }),
        ),
      ),
      Match.when(owl.propertyChainAxiom.value, () =>
        state(
          Axiom.SubObjectPropertyOf({
            chain: this.list(object).map((term) => this.objectProperty(term)),
            superProperty: this.objectProperty(subject),
          }),
        ),
      ),
      Match.when(owl.equivalentProperty.value, () =>
        this.propertyAxiom(
          [subject, object],
          (properties) => Axiom.EquivalentObjectProperties({ properties }),
          (properties) => Axiom.EquivalentDataProperties({ properties }),
        ),
      ),
      Match.when(owl.propertyDisjointWith.value, () => this.disjoint([subject, object])),
      Match.when(owl.inverseOf.value, () => {
        // On a blank node this is the expression for an inverse, not an axiom.
        if (Term.isNamedNode(subject))
          state(
            Axiom.InverseObjectProperties({
              first: this.objectProperty(subject),
              second: this.objectProperty(object),
            }),
          );
      }),
      Match.when(rdfs.domain.value, () => this.domain(subject, object)),
      Match.when(rdfs.range.value, () => this.range(subject, object)),
      Match.when(owl.sameAs.value, () =>
        state(Axiom.SameIndividual({ individuals: this.individuals([subject, object]) })),
      ),
      Match.when(owl.differentFrom.value, () =>
        state(Axiom.DifferentIndividuals({ individuals: this.individuals([subject, object]) })),
      ),
      Match.when(owl.topObjectProperty.value, () => this.builtInAssertion(quad, subject, object)),
      Match.when(owl.bottomObjectProperty.value, () =>
        this.builtInAssertion(quad, subject, object),
      ),
      Match.when(owl.bottomDataProperty.value, () => this.builtInAssertion(quad, subject, object)),
      Match.orElse(() => {
        this.ignored.push(quad);
      }),
    );
  }

  builtInAssertion(quad: Term.Quad, subject: Individual, object: Term.Object): void {
    if (Term.isLiteral(object))
      this.axioms.push(
        Axiom.DataPropertyAssertion({
          negative: false,
          property: quad.predicate,
          subject,
          value: object,
        }),
      );
    else if (isIndividual(object))
      this.axioms.push(
        Axiom.ObjectPropertyAssertion({
          negative: false,
          property: { iri: quad.predicate, inverse: false },
          subject,
          object,
        }),
      );
  }

  equivalentClass(subject: Individual, object: Term.Object): void {
    if (this.isDataRange(subject) || this.isDataRange(object)) {
      if (Term.isNamedNode(subject))
        this.axioms.push(Axiom.DatatypeDefinition({ iri: subject, range: this.dataRange(object) }));
      else this.problem('Only a named datatype can be defined', subject);
    } else this.axioms.push(Axiom.EquivalentClasses({ classes: this.classes([subject, object]) }));
  }

  hasKey(subject: Individual, object: Term.Object): void {
    const properties = this.list(object);
    const isData = (term: Term.Object): boolean =>
      Term.isNamedNode(term) &&
      this.hasKind(term.value, 'DataProperty') &&
      !this.hasKind(term.value, 'ObjectProperty');
    this.axioms.push(
      Axiom.HasKey({
        keyed: this.classExpression(subject),
        objectProperties: properties
          .filter((term) => !isData(term))
          .map((term) => this.objectProperty(term)),
        dataProperties: properties.filter(isData).map((term) => this.dataProperty(term)),
      }),
    );
  }

  domain(subject: Individual, object: Term.Object): void {
    const domain = this.classExpression(object);
    this.propertyAxiom(
      [subject],
      () => Axiom.ObjectPropertyDomain({ property: this.objectProperty(subject), domain }),
      () => Axiom.DataPropertyDomain({ property: this.dataProperty(subject), domain }),
    );
  }

  range(subject: Individual, object: Term.Object): void {
    const kinds = this.propertyKinds([subject]);
    const isData = this.isDataRange(object);
    if (kinds.has('DataProperty') && (isData || !kinds.has('ObjectProperty')))
      this.axioms.push(
        Axiom.DataPropertyRange({
          property: this.dataProperty(subject),
          range: this.dataRange(object),
        }),
      );
    else if (kinds.has('ObjectProperty'))
      this.axioms.push(
        Axiom.ObjectPropertyRange({
          property: this.objectProperty(subject),
          range: this.classExpression(object),
        }),
      );
  }
}

/**
 * Reads the axioms of a graph.
 *
 * @internal
 */
export const read = (source: Dataset.Dataset, known: KindsOf = () => NO_KINDS): Reading =>
  new Reader(source, known).read();

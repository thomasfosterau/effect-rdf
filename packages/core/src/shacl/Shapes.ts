/**
 * Shapes graphs: parsing an RDF shapes graph into a typed, validated model of
 * node shapes and property shapes with their targets and constraints
 * (SHACL Core §2–§4, plus the SHACL-SPARQL constructs needed to delegate to a
 * `Sparql.SparqlConstraintEvaluator`).
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Shapes } from "@thomasfosterau/effect-rdf/shacl"
 *
 * const program = Effect.gen(function* () {
 *   const shapes = yield* Shapes.parse(shapesDataset)
 *   for (const shape of shapes.shapes) console.log(shape._tag, shape.id.key)
 * })
 * ```
 *
 * @since 0.1.0
 */
import { Dataset, Rdfs, Term, Vocab, Xsd } from '../index.ts';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as Match from 'effect/Match';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as Regex from '../internal/regex.ts';
import * as Path from './Path.ts';
import { SH, sh } from './Vocabulary.ts';

const { rdfs, xsd } = Vocab;

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * The shapes graph is ill-formed (§3.4.1 "ill-formed shapes graph"), so it
 * cannot be used for validation.
 *
 * @since 0.1.0
 * @category errors
 */
export class ShapesGraphError extends Schema.TaggedError<
  ShapesGraphError,
  { readonly brand: unique symbol }
>()('ShapesGraphError', {
  message: Schema.String,
  /** The N-Triples form of the offending node, when known. */
  node: Schema.optional(Schema.String),
}) {}

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * The identifier of a shape: an IRI or a blank node of the shapes graph.
 *
 * @since 0.1.0
 * @category models
 */
export type ShapeId = Term.NamedNode | Term.BlankNode;

/**
 * A target declaration (§2.1.3).
 *
 * @since 0.1.0
 * @category models
 */
export type Target =
  | { readonly _tag: 'TargetNode'; readonly node: Term.GroundTerm }
  | { readonly _tag: 'TargetClass'; readonly class: Term.Resource; readonly implicit: boolean }
  | { readonly _tag: 'TargetSubjectsOf'; readonly predicate: Term.NamedNode }
  | { readonly _tag: 'TargetObjectsOf'; readonly predicate: Term.NamedNode }
  | {
      /** A SPARQL-based target or custom target type (`sh:target`). */
      readonly _tag: 'SparqlTarget';
      readonly node: Term.GroundTerm;
    };

/**
 * The node kinds of `sh:nodeKind`.
 *
 * @since 0.1.0
 * @category models
 */
export type NodeKind =
  | 'BlankNode'
  | 'IRI'
  | 'Literal'
  | 'BlankNodeOrIRI'
  | 'BlankNodeOrLiteral'
  | 'IRIOrLiteral';

/**
 * A constraint on a value node set, i.e. an instance of a constraint
 * component with its parameter values (§2.2, §4).
 *
 * @since 0.1.0
 * @category models
 */
export type Constraint =
  | { readonly _tag: 'Class'; readonly class: Term.Resource }
  | { readonly _tag: 'Datatype'; readonly datatype: Term.NamedNode }
  | { readonly _tag: 'NodeKind'; readonly nodeKind: NodeKind }
  | { readonly _tag: 'MinCount'; readonly minCount: number }
  | { readonly _tag: 'MaxCount'; readonly maxCount: number }
  | { readonly _tag: 'MinExclusive'; readonly value: Term.GroundTerm }
  | { readonly _tag: 'MinInclusive'; readonly value: Term.GroundTerm }
  | { readonly _tag: 'MaxExclusive'; readonly value: Term.GroundTerm }
  | { readonly _tag: 'MaxInclusive'; readonly value: Term.GroundTerm }
  | { readonly _tag: 'MinLength'; readonly minLength: number }
  | { readonly _tag: 'MaxLength'; readonly maxLength: number }
  | {
      readonly _tag: 'Pattern';
      readonly pattern: string;
      readonly flags: string;
      /** Whether a string matches the pattern (in time linear in its length). */
      readonly test: (value: string) => boolean;
    }
  | { readonly _tag: 'LanguageIn'; readonly languages: ReadonlyArray<string> }
  | { readonly _tag: 'UniqueLang' }
  | { readonly _tag: 'Equals'; readonly predicate: Term.NamedNode }
  | { readonly _tag: 'Disjoint'; readonly predicate: Term.NamedNode }
  | { readonly _tag: 'LessThan'; readonly predicate: Term.NamedNode }
  | { readonly _tag: 'LessThanOrEquals'; readonly predicate: Term.NamedNode }
  | { readonly _tag: 'Not'; readonly shape: ShapeId }
  | { readonly _tag: 'And'; readonly shapes: ReadonlyArray<ShapeId> }
  | { readonly _tag: 'Or'; readonly shapes: ReadonlyArray<ShapeId> }
  | { readonly _tag: 'Xone'; readonly shapes: ReadonlyArray<ShapeId> }
  | { readonly _tag: 'Node'; readonly shape: ShapeId }
  | { readonly _tag: 'Property'; readonly shape: ShapeId }
  | {
      readonly _tag: 'QualifiedMinCount';
      readonly shape: ShapeId;
      readonly count: number;
      readonly disjoint: boolean;
      /** Sibling qualified value shapes (only used when `disjoint`). */
      readonly siblings: ReadonlyArray<ShapeId>;
    }
  | {
      readonly _tag: 'QualifiedMaxCount';
      readonly shape: ShapeId;
      readonly count: number;
      readonly disjoint: boolean;
      readonly siblings: ReadonlyArray<ShapeId>;
    }
  | {
      readonly _tag: 'Closed';
      readonly ignoredProperties: ReadonlyArray<Term.NamedNode>;
      /** Predicates allowed by `sh:property` predicate paths and `sh:ignoredProperties`. */
      readonly allowedProperties: ReadonlyArray<Term.NamedNode>;
    }
  | { readonly _tag: 'HasValue'; readonly value: Term.GroundTerm }
  | { readonly _tag: 'In'; readonly values: ReadonlyArray<Term.GroundTerm> }
  | SparqlConstraint
  | ComponentConstraint;

/**
 * A SHACL-SPARQL constraint (`sh:sparql`), evaluated by a
 * `Sparql.SparqlConstraintEvaluator`.
 *
 * @since 0.1.0
 * @category models
 */
export interface SparqlConstraint {
  readonly _tag: 'Sparql';
  /** The `sh:SPARQLConstraint` node in the shapes graph. */
  readonly node: Term.NamedNode | Term.BlankNode;
}

/**
 * An instance of a custom (SPARQL-based) constraint component declared in the
 * shapes graph, evaluated by a `Sparql.SparqlConstraintEvaluator`.
 *
 * @since 0.1.0
 * @category models
 */
export interface ComponentConstraint {
  readonly _tag: 'Component';
  readonly component: Term.NamedNode | Term.BlankNode;
  /** The parameter bindings of this constraint, keyed by parameter path. */
  readonly parameters: ReadonlyArray<{
    readonly path: Term.NamedNode;
    readonly value: Term.GroundTerm;
  }>;
}

/**
 * The tags of all constraint kinds.
 *
 * @since 0.1.0
 * @category models
 */
export type ConstraintTag = Constraint['_tag'];

interface ShapeBase {
  readonly id: ShapeId;
  readonly targets: ReadonlyArray<Target>;
  readonly constraints: ReadonlyArray<Constraint>;
  /** `sh:severity`, defaulting to `sh:Violation`. */
  readonly severity: Term.NamedNode;
  /** `sh:message` values. */
  readonly messages: ReadonlyArray<Term.Literal>;
  /** `sh:deactivated true`. */
  readonly deactivated: boolean;
}

/**
 * A node shape (§2.2): its constraints apply to the focus node itself.
 *
 * @since 0.1.0
 * @category models
 */
export interface NodeShape extends ShapeBase {
  readonly _tag: 'NodeShape';
}

/**
 * A property shape (§2.3): its constraints apply to the values reachable
 * from the focus node via `path`.
 *
 * @since 0.1.0
 * @category models
 */
export interface PropertyShape extends ShapeBase {
  readonly _tag: 'PropertyShape';
  readonly path: Path.Path;
}

/**
 * @since 0.1.0
 * @category models
 */
export type Shape = NodeShape | PropertyShape;

/**
 * A parsed shapes graph.
 *
 * @since 0.1.0
 * @category models
 */
export interface ShapesGraph {
  readonly _tag: 'ShapesGraph';
  /** The RDF shapes graph this model was parsed from. */
  readonly dataset: Dataset.Dataset;
  /** Every shape of the shapes graph, in a deterministic order. */
  readonly shapes: ReadonlyArray<Shape>;
  /** Shapes indexed by the N-Triples form of their identifier. */
  readonly index: HashMap.HashMap<string, Shape>;
}

// -----------------------------------------------------------------------------
// Accessors
// -----------------------------------------------------------------------------

/**
 * @since 0.1.0
 * @category guards
 */
export const isShapesGraph = (input: unknown): input is ShapesGraph =>
  Predicate.isTagged(input, 'ShapesGraph');

/**
 * Looks up a shape by its identifier.
 *
 * @since 0.1.0
 * @category accessors
 */
export const get = (self: ShapesGraph, id: Term.Term): Option.Option<Shape> =>
  HashMap.get(self.index, id.key);

/**
 * The shapes that declare at least one target and are not deactivated.
 *
 * @since 0.1.0
 * @category accessors
 */
export const targetedShapes = (self: ShapesGraph): ReadonlyArray<Shape> =>
  self.shapes.filter((shape) => !shape.deactivated && Array.isReadonlyArrayNonEmpty(shape.targets));

/**
 * Whether the shapes graph uses SHACL-SPARQL features (SPARQL constraints,
 * SPARQL-based constraint components or SPARQL-based targets).
 *
 * @since 0.1.0
 * @category accessors
 */
export const usesSparql = (self: ShapesGraph): boolean =>
  self.shapes.some(
    (shape) =>
      shape.targets.some(Predicate.isTagged('SparqlTarget')) ||
      shape.constraints.some(
        (constraint) =>
          Predicate.isTagged(constraint, 'Sparql') || Predicate.isTagged(constraint, 'Component'),
      ),
  );

const componentNames: Record.ReadonlyRecord<
  Exclude<ConstraintTag, 'Sparql' | 'Component'>,
  string
> = {
  Class: 'ClassConstraintComponent',
  Datatype: 'DatatypeConstraintComponent',
  NodeKind: 'NodeKindConstraintComponent',
  MinCount: 'MinCountConstraintComponent',
  MaxCount: 'MaxCountConstraintComponent',
  MinExclusive: 'MinExclusiveConstraintComponent',
  MinInclusive: 'MinInclusiveConstraintComponent',
  MaxExclusive: 'MaxExclusiveConstraintComponent',
  MaxInclusive: 'MaxInclusiveConstraintComponent',
  MinLength: 'MinLengthConstraintComponent',
  MaxLength: 'MaxLengthConstraintComponent',
  Pattern: 'PatternConstraintComponent',
  LanguageIn: 'LanguageInConstraintComponent',
  UniqueLang: 'UniqueLangConstraintComponent',
  Equals: 'EqualsConstraintComponent',
  Disjoint: 'DisjointConstraintComponent',
  LessThan: 'LessThanConstraintComponent',
  LessThanOrEquals: 'LessThanOrEqualsConstraintComponent',
  Not: 'NotConstraintComponent',
  And: 'AndConstraintComponent',
  Or: 'OrConstraintComponent',
  Xone: 'XoneConstraintComponent',
  Node: 'NodeConstraintComponent',
  Property: 'PropertyConstraintComponent',
  QualifiedMinCount: 'QualifiedMinCountConstraintComponent',
  QualifiedMaxCount: 'QualifiedMaxCountConstraintComponent',
  Closed: 'ClosedConstraintComponent',
  HasValue: 'HasValueConstraintComponent',
  In: 'InConstraintComponent',
};

/**
 * The constraint component IRI of a constraint (e.g.
 * `sh:MinCountConstraintComponent`).
 *
 * @since 0.1.0
 * @category accessors
 */
export const componentOf = (constraint: Constraint): Term.NamedNode | Term.BlankNode => {
  return Match.value(constraint).pipe(
    Match.tag('Sparql', () => sh.SPARQLConstraintComponent),
    Match.tag('Component', (custom) => custom.component),
    Match.orElse((core) => Term.namedNode(SH + componentNames[core._tag])),
  );
};

// -----------------------------------------------------------------------------
// Parsing
// -----------------------------------------------------------------------------

class ParseFailure {
  readonly message: string;
  readonly node: Option.Option<Term.Term>;
  constructor(message: string, node: Option.Option<Term.Term>) {
    this.message = message;
    this.node = node;
  }
}

const TRUE = Term.literal('true', xsd.boolean).key;

const nodeKinds: Record.ReadonlyRecord<string, NodeKind> = Record.fromEntries(
  Array.map(
    [
      'BlankNode',
      'IRI',
      'Literal',
      'BlankNodeOrIRI',
      'BlankNodeOrLiteral',
      'IRIOrLiteral',
    ] as const,
    (key) => [SH + key, key] as const,
  ),
);

/** Parameters of the core constraint components (§4). */
const coreParameters: ReadonlyArray<Term.NamedNode> = [
  sh.class,
  sh.datatype,
  sh.nodeKind,
  sh.minCount,
  sh.maxCount,
  sh.minExclusive,
  sh.minInclusive,
  sh.maxExclusive,
  sh.maxInclusive,
  sh.minLength,
  sh.maxLength,
  sh.pattern,
  sh.flags,
  sh.languageIn,
  sh.uniqueLang,
  sh.equals,
  sh.disjoint,
  sh.lessThan,
  sh.lessThanOrEquals,
  sh.not,
  sh.and,
  sh.or,
  sh.xone,
  sh.node,
  sh.property,
  sh.qualifiedValueShape,
  sh.qualifiedValueShapesDisjoint,
  sh.qualifiedMinCount,
  sh.qualifiedMaxCount,
  sh.closed,
  sh.ignoredProperties,
  sh.hasValue,
  sh.in,
  sh.sparql,
];

const targetPredicates: ReadonlyArray<Term.NamedNode> = [
  sh.targetNode,
  sh.targetClass,
  sh.targetSubjectsOf,
  sh.targetObjectsOf,
  sh.target,
];

const rangeParameters = [
  [sh.minExclusive, 'MinExclusive'],
  [sh.minInclusive, 'MinInclusive'],
  [sh.maxExclusive, 'MaxExclusive'],
  [sh.maxInclusive, 'MaxInclusive'],
] as const;

const pairParameters = [
  [sh.equals, 'Equals'],
  [sh.disjoint, 'Disjoint'],
  [sh.lessThan, 'LessThan'],
  [sh.lessThanOrEquals, 'LessThanOrEquals'],
] as const;

const logicalParameters = [
  [sh.and, 'And'],
  [sh.or, 'Or'],
  [sh.xone, 'Xone'],
] as const;

interface ComponentDeclaration {
  readonly component: Term.NamedNode | Term.BlankNode;
  readonly mandatory: ReadonlyArray<Term.NamedNode>;
  readonly optional: ReadonlyArray<Term.NamedNode>;
}

type ComponentParameter = ComponentConstraint['parameters'][number];

const isShapeId: (t: Term.Term) => t is ShapeId = Term.isResource;

/**
 * Parses a shapes graph synchronously, returning a `Result`.
 *
 * @since 0.1.0
 * @category parsing
 */
export const parseResult = (
  dataset: Dataset.Dataset,
): Result.Result<ShapesGraph, ShapesGraphError> =>
  Result.try({
    try: () => parseUnsafe(dataset),
    catch: (entry) => {
      if (entry instanceof ParseFailure) {
        return new ShapesGraphError(
          Option.match(entry.node, {
            onNone: () => ({ message: entry.message }),
            onSome: (node) => ({ message: entry.message, node: node.key }),
          }),
        );
      }
      throw entry;
    },
  });

/**
 * Parses a shapes graph into a typed model. Fails with a `ShapesGraphError`
 * when the shapes graph is ill-formed (e.g. malformed paths or lists,
 * parameters with values of the wrong kind, or invalid regular expressions).
 *
 * @since 0.1.0
 * @category parsing
 */
export const parse = (dataset: Dataset.Dataset): Effect.Effect<ShapesGraph, ShapesGraphError> =>
  Effect.suspend(() => Effect.fromResult(parseResult(dataset)));

const failShapes = (message: string, node?: Term.Term): never => {
  throw new ParseFailure(message, Option.fromUndefinedOr(node));
};

const isTrue = (term: Term.Term): boolean => term.key === TRUE;

const isTrueOption = (option: Option.Option<Term.Term>): boolean => Option.exists(option, isTrue);

const shapeRef = (owner: Term.Term, namedNode: Term.NamedNode, term: Term.Term): ShapeId =>
  isShapeId(term)
    ? term
    : failShapes(
        `the value of ${namedNode.key} on ${owner.key} must be an IRI or blank node`,
        owner,
      );

const resourceOf = (owner: Term.Term, term: Term.Term, message: string): Term.Resource =>
  Term.isResource(term) ? term : failShapes(message, owner);

const iriOf = (owner: Term.Term, namedNode: Term.NamedNode, term: Term.Term): Term.NamedNode =>
  Term.isNamedNode(term)
    ? term
    : failShapes(`the value of ${namedNode.key} on ${owner.key} must be an IRI`, owner);

const nonNegativeInteger = (
  owner: Term.Term,
  namedNode: Term.NamedNode,
  term: Term.Term,
): number => {
  if (
    Term.isLiteral(term) &&
    Xsd.isIntegerDatatype(term.datatype.value) &&
    Xsd.isWellFormed(term)
  ) {
    const count = Number(term.value);
    if (count >= 0) return count;
  }
  return failShapes(
    `the value of ${namedNode.key} on ${owner.key} must be a non-negative xsd:integer`,
    owner,
  );
};

/** Reads values from the shapes graph, failing on ill-formed lists and repeated values. */
interface Reader {
  readonly g: Dataset.Dataset;
  readonly objects: (s: Term.Term, p: Term.NamedNode) => ReadonlyArray<Term.GroundTerm>;
  readonly list: (
    owner: Term.Term,
    head: Term.Term,
    p: Term.NamedNode,
  ) => ReadonlyArray<Term.GroundTerm>;
  readonly single: (s: Term.Term, p: Term.NamedNode) => Option.Option<Term.GroundTerm>;
}

const makeReader = (dataset: Dataset.Dataset): Reader => {
  const objects = (term: Term.Term, namedNode: Term.NamedNode): ReadonlyArray<Term.GroundTerm> =>
    isShapeId(term) ? Dataset.objectsOf(dataset, term, namedNode) : [];
  const list = (
    owner: Term.Term,
    head: Term.Term,
    namedNode: Term.NamedNode,
  ): ReadonlyArray<Term.GroundTerm> => {
    const items = Term.isObject(head) ? Dataset.list(dataset, head) : Option.none();
    if (Option.isNone(items))
      return failShapes(
        `the value of ${namedNode.key} on ${owner.key} must be a well-formed RDF list`,
        owner,
      );
    return items.value;
  };
  const single = (term: Term.Term, namedNode: Term.NamedNode): Option.Option<Term.GroundTerm> => {
    const vs = objects(term, namedNode);
    if (vs.length > 1) failShapes(`${term.key} has more than one value for ${namedNode.key}`, term);
    return Array.head(vs);
  };
  return { g: dataset, objects, list, single };
};

// --- Custom constraint components -------------------------------------------

const parameterPath = (reader: Reader, term: Term.Term, param: Term.GroundTerm): Term.NamedNode =>
  Option.getOrElse(Option.filter(reader.single(param, sh.path), Term.isNamedNode), () =>
    failShapes(`parameter ${param.key} of ${term.key} must have an IRI sh:path`, param),
  );

const componentDeclarations = (reader: Reader): ReadonlyArray<ComponentDeclaration> =>
  Array.flatMap(Rdfs.instancesOf(reader.g, sh.ConstraintComponent), (subject) => {
    if (!isShapeId(subject) || (Term.isNamedNode(subject) && subject.value.startsWith(SH)))
      return [];
    const parameters = Array.map(reader.objects(subject, sh.parameter), (param) => {
      const path = parameterPath(reader, subject, param);
      return { path, optional: isTrueOption(reader.single(param, sh.optional)) };
    });
    const mandatory = Array.map(
      Array.filter(parameters, (parameter) => !parameter.optional),
      (parameter) => parameter.path,
    );
    const optional = Array.map(
      Array.filter(parameters, (parameter) => parameter.optional),
      (parameter) => parameter.path,
    );
    return Array.isReadonlyArrayNonEmpty(mandatory)
      ? [{ component: subject, mandatory, optional }]
      : [];
  });

// --- Collect shapes (§2.1) --------------------------------------------------

const collectCandidates = (
  reader: Reader,
  components: ReadonlyArray<ComponentDeclaration>,
): ReadonlyArray<ShapeId> => {
  const candidates = MutableHashMap.empty<string, ShapeId>();
  const addCandidate = (term: Term.Term, reason: string) => {
    if (!isShapeId(term)) failShapes(`${term.key} cannot be a shape (${reason})`, term);
    else if (!MutableHashMap.has(candidates, term.key))
      MutableHashMap.set(candidates, term.key, term);
  };
  Array.forEach([sh.NodeShape, sh.PropertyShape], (cls) =>
    Array.forEach(Rdfs.instancesOf(reader.g, cls), (subject) =>
      addCandidate(subject, `instance of ${cls.key}`),
    ),
  );
  const subjectTriggers = [
    ...targetPredicates,
    ...coreParameters,
    ...components.flatMap((component) => component.mandatory),
  ];
  Array.forEach(subjectTriggers, (subjectTrigger) =>
    Array.forEach(Dataset.match(reader.g, { predicate: subjectTrigger }), (quad) => {
      if (!Term.isTriple(quad.subject))
        addCandidate(quad.subject, `subject of ${subjectTrigger.key}`);
    }),
  );
  Array.forEach([sh.node, sh.property, sh.qualifiedValueShape, sh.not], (namedNode) =>
    Array.forEach(Dataset.match(reader.g, { predicate: namedNode }), (quad) =>
      addCandidate(quad.object, `value of ${namedNode.key}`),
    ),
  );
  Array.forEach([sh.and, sh.or, sh.xone], (namedNode) =>
    Array.forEach(Dataset.match(reader.g, { predicate: namedNode }), (quad) =>
      Array.forEach(reader.list(quad.subject, quad.object, namedNode), (member) =>
        addCandidate(member, `member of ${namedNode.key}`),
      ),
    ),
  );
  return Array.sort(MutableHashMap.values(candidates), Term.compare);
};

// --- Parse each shape -------------------------------------------------------

const parseTargets = (
  reader: Reader,
  id: ShapeId,
  classInstances: MutableHashSet.MutableHashSet<string>,
): ReadonlyArray<Target> => [
  ...Array.map(objects(reader, id, sh.targetNode), (node): Target => ({
    _tag: 'TargetNode',
    node,
  })),
  ...Array.map(objects(reader, id, sh.targetClass), (groundTerm): Target => ({
    _tag: 'TargetClass',
    class: resourceOf(id, groundTerm, `the value of sh:targetClass on ${id.key} must be an IRI`),
    implicit: false,
  })),
  ...(Term.isNamedNode(id) && MutableHashSet.has(classInstances, id.key)
    ? [{ _tag: 'TargetClass', class: id, implicit: true } satisfies Target]
    : []),
  ...Array.map(objects(reader, id, sh.targetSubjectsOf), (groundTerm): Target => ({
    _tag: 'TargetSubjectsOf',
    predicate: iriOf(id, sh.targetSubjectsOf, groundTerm),
  })),
  ...Array.map(objects(reader, id, sh.targetObjectsOf), (groundTerm): Target => ({
    _tag: 'TargetObjectsOf',
    predicate: iriOf(id, sh.targetObjectsOf, groundTerm),
  })),
  ...Array.map(objects(reader, id, sh.target), (node): Target => ({ _tag: 'SparqlTarget', node })),
];

const objects = (reader: Reader, term: Term.Term, namedNode: Term.NamedNode) =>
  reader.objects(term, namedNode);

const valueConstraints = (reader: Reader, id: ShapeId): ReadonlyArray<Constraint> => [
  ...Array.map(objects(reader, id, sh.class), (groundTerm): Constraint => ({
    _tag: 'Class',
    class: resourceOf(id, groundTerm, `the value of sh:class on ${id.key} must be an IRI`),
  })),
  ...Array.map(objects(reader, id, sh.datatype), (groundTerm): Constraint => ({
    _tag: 'Datatype',
    datatype: iriOf(id, sh.datatype, groundTerm),
  })),
  ...Array.map(objects(reader, id, sh.nodeKind), (groundTerm): Constraint => ({
    _tag: 'NodeKind',
    nodeKind: Option.getOrElse(
      Record.get(nodeKinds, Term.isNamedNode(groundTerm) ? groundTerm.value : ''),
      () => failShapes(`${groundTerm.key} is not a valid sh:nodeKind`, id),
    ),
  })),
  ...Array.map(objects(reader, id, sh.minCount), (groundTerm): Constraint => ({
    _tag: 'MinCount',
    minCount: nonNegativeInteger(id, sh.minCount, groundTerm),
  })),
  ...Array.map(objects(reader, id, sh.maxCount), (groundTerm): Constraint => ({
    _tag: 'MaxCount',
    maxCount: nonNegativeInteger(id, sh.maxCount, groundTerm),
  })),
  ...Array.flatMap(rangeParameters, ([namedNode, tag]) =>
    Array.map(objects(reader, id, namedNode), (groundTerm): Constraint =>
      Term.isLiteral(groundTerm)
        ? { _tag: tag, value: groundTerm }
        : failShapes(`the value of ${namedNode.key} on ${id.key} must be a literal`, id),
    ),
  ),
  ...Array.map(objects(reader, id, sh.minLength), (groundTerm): Constraint => ({
    _tag: 'MinLength',
    minLength: nonNegativeInteger(id, sh.minLength, groundTerm),
  })),
  ...Array.map(objects(reader, id, sh.maxLength), (groundTerm): Constraint => ({
    _tag: 'MaxLength',
    maxLength: nonNegativeInteger(id, sh.maxLength, groundTerm),
  })),
  ...patternConstraints(reader, id),
  ...Array.map(objects(reader, id, sh.languageIn), (groundTerm): Constraint => ({
    _tag: 'LanguageIn',
    languages: Array.map(reader.list(id, groundTerm, sh.languageIn), (target) =>
      Term.isLiteral(target)
        ? target.value
        : failShapes(`sh:languageIn members of ${id.key} must be literals`, id),
    ),
  })),
  ...Array.flatMap(objects(reader, id, sh.uniqueLang), (groundTerm): ReadonlyArray<Constraint> =>
    isTrue(groundTerm) ? [{ _tag: 'UniqueLang' }] : [],
  ),
  ...Array.flatMap(pairParameters, ([namedNode, tag]) =>
    Array.map(objects(reader, id, namedNode), (groundTerm): Constraint => ({
      _tag: tag,
      predicate: iriOf(id, namedNode, groundTerm),
    })),
  ),
];

const patternConstraints = (reader: Reader, id: ShapeId): ReadonlyArray<Constraint> => {
  const patterns = objects(reader, id, sh.pattern);
  if (Array.isReadonlyArrayEmpty(patterns)) return [];
  const flags = Option.match(reader.single(id, sh.flags), {
    onNone: () => '',
    onSome: (groundTerm) =>
      Term.isLiteral(groundTerm)
        ? groundTerm.value
        : failShapes(`the value of sh:flags on ${id.key} must be a literal`, id),
  });
  return Array.map(patterns, (pattern): Constraint => {
    if (!Term.isLiteral(pattern))
      return failShapes(`the value of sh:pattern on ${id.key} must be a literal`, id);
    return Result.match(Regex.compileCached(pattern.value, 'xpath', flags), {
      onFailure: (error) =>
        failShapes(`invalid regular expression: ${error} (sh:pattern on ${id.key})`, id),
      onSuccess: (regex) => ({
        _tag: 'Pattern',
        pattern: pattern.value,
        flags,
        test: (value) => Regex.test(regex, value),
      }),
    });
  });
};

const shapeConstraints = (reader: Reader, id: ShapeId): ReadonlyArray<Constraint> => [
  ...Array.map(objects(reader, id, sh.not), (groundTerm): Constraint => ({
    _tag: 'Not',
    shape: shapeRef(id, sh.not, groundTerm),
  })),
  ...Array.flatMap(logicalParameters, ([namedNode, tag]) =>
    Array.map(objects(reader, id, namedNode), (groundTerm): Constraint => ({
      _tag: tag,
      shapes: reader.list(id, groundTerm, namedNode).map((match) => shapeRef(id, namedNode, match)),
    })),
  ),
  ...Array.map(objects(reader, id, sh.node), (groundTerm): Constraint => ({
    _tag: 'Node',
    shape: shapeRef(id, sh.node, groundTerm),
  })),
  ...Array.map(objects(reader, id, sh.property), (groundTerm): Constraint => ({
    _tag: 'Property',
    shape: shapeRef(id, sh.property, groundTerm),
  })),
];

/** The other qualified value shapes of the property shapes beside `id`. */
const siblingShapes = (reader: Reader, id: ShapeId, shapeId: ShapeId): ReadonlyArray<ShapeId> => {
  const siblings = MutableHashMap.empty<string, ShapeId>();
  Array.forEach(Dataset.subjectsOf(reader.g, sh.property, id), (parent) =>
    Array.forEach(objects(reader, parent, sh.property), (sibling) =>
      Array.forEach(objects(reader, sibling, sh.qualifiedValueShape), (sq) => {
        if (sq.key !== shapeId.key && isShapeId(sq)) MutableHashMap.set(siblings, sq.key, sq);
      }),
    ),
  );
  return Array.fromIterable(MutableHashMap.values(siblings));
};

const qualifiedConstraints = (reader: Reader, id: ShapeId): ReadonlyArray<Constraint> => {
  const qualifiedShapes = objects(reader, id, sh.qualifiedValueShape);
  if (Array.isReadonlyArrayEmpty(qualifiedShapes)) return [];
  const minNode = reader.single(id, sh.qualifiedMinCount);
  const maxNode = reader.single(id, sh.qualifiedMaxCount);
  const disjoint = isTrueOption(reader.single(id, sh.qualifiedValueShapesDisjoint));
  return Array.flatMap(qualifiedShapes, (qNode) => {
    const shapeId = shapeRef(id, sh.qualifiedValueShape, qNode);
    const common = {
      shape: shapeId,
      disjoint,
      siblings: disjoint ? siblingShapes(reader, id, shapeId) : [],
    };
    return [
      ...Option.toArray(
        Option.map(minNode, (groundTerm): Constraint => ({
          _tag: 'QualifiedMinCount',
          count: nonNegativeInteger(id, sh.qualifiedMinCount, groundTerm),
          ...common,
        })),
      ),
      ...Option.toArray(
        Option.map(maxNode, (groundTerm): Constraint => ({
          _tag: 'QualifiedMaxCount',
          count: nonNegativeInteger(id, sh.qualifiedMaxCount, groundTerm),
          ...common,
        })),
      ),
    ];
  });
};

const closedConstraints = (reader: Reader, id: ShapeId): ReadonlyArray<Constraint> => {
  if (!isTrueOption(reader.single(id, sh.closed))) return [];
  const ignoredProperties = Option.match(reader.single(id, sh.ignoredProperties), {
    onNone: (): ReadonlyArray<Term.NamedNode> => [],
    onSome: (node) =>
      Array.map(reader.list(id, node, sh.ignoredProperties), (groundTerm) =>
        iriOf(id, sh.ignoredProperties, groundTerm),
      ),
  });
  const allowed = MutableHashMap.empty<string, Term.NamedNode>();
  Array.forEach(objects(reader, id, sh.property), (groundTerm) =>
    Array.forEach(objects(reader, groundTerm, sh.path), (path) => {
      if (Term.isNamedNode(path)) MutableHashMap.set(allowed, path.key, path);
    }),
  );
  Array.forEach(ignoredProperties, (ignoredProperty) => {
    MutableHashMap.set(allowed, ignoredProperty.key, ignoredProperty);
  });
  return [
    {
      _tag: 'Closed',
      ignoredProperties,
      allowedProperties: Array.fromIterable(MutableHashMap.values(allowed)),
    },
  ];
};

const sparqlConstraints = (reader: Reader, id: ShapeId): ReadonlyArray<Constraint> =>
  Array.flatMap(objects(reader, id, sh.sparql), (groundTerm): ReadonlyArray<Constraint> => {
    if (!isShapeId(groundTerm))
      return failShapes(`the value of sh:sparql on ${id.key} must be an IRI or blank node`, id);
    return isTrueOption(reader.single(groundTerm, sh.deactivated))
      ? []
      : [{ _tag: 'Sparql', node: groundTerm }];
  });

const noParameters: ReadonlyArray<ReadonlyArray<ComponentParameter>> = [[]];

const componentConstraints = (
  reader: Reader,
  id: ShapeId,
  components: ReadonlyArray<ComponentDeclaration>,
): ReadonlyArray<Constraint> =>
  Array.flatMap(components, (decl): ReadonlyArray<Constraint> => {
    const bindings = Array.map(
      [...decl.mandatory, ...decl.optional],
      (namedNode) => [namedNode, objects(reader, id, namedNode)] as const,
    );
    if (
      decl.mandatory.some((namedNode) => Array.isReadonlyArrayEmpty(objects(reader, id, namedNode)))
    )
      return [];
    // One constraint per combination of parameter values.
    const combos = Array.reduce(bindings, noParameters, (acc, [path, values]) =>
      Array.isReadonlyArrayEmpty(values)
        ? acc
        : Array.flatMap(acc, (combo) =>
            values.map((value) => Array.append(combo, { path, value })),
          ),
    );
    return Array.map(combos, (parameters): Constraint => ({
      _tag: 'Component',
      component: decl.component,
      parameters,
    }));
  });

const parseShape = (
  reader: Reader,
  components: ReadonlyArray<ComponentDeclaration>,
  classInstances: MutableHashSet.MutableHashSet<string>,
  id: ShapeId,
): Shape => {
  const targets = parseTargets(reader, id, classInstances);

  // Shape characteristics
  const severity = Option.match(reader.single(id, sh.severity), {
    onNone: () => sh.Violation,
    onSome: (node) => iriOf(id, sh.severity, node),
  });
  const messages = objects(reader, id, sh.message).filter(Term.isLiteral);
  const deactivated = isTrueOption(reader.single(id, sh.deactivated));

  const constraints: ReadonlyArray<Constraint> = [
    ...valueConstraints(reader, id),
    ...shapeConstraints(reader, id),
    ...qualifiedConstraints(reader, id),
    ...closedConstraints(reader, id),
    ...Array.map(objects(reader, id, sh.hasValue), (groundTerm): Constraint => ({
      _tag: 'HasValue',
      value: groundTerm,
    })),
    ...Array.map(objects(reader, id, sh.in), (groundTerm): Constraint => ({
      _tag: 'In',
      values: reader.list(id, groundTerm, sh.in),
    })),
    ...sparqlConstraints(reader, id),
    ...componentConstraints(reader, id, components),
  ];

  // Property shape?
  return Option.match(reader.single(id, sh.path), {
    onNone: (): Shape => ({
      _tag: 'NodeShape',
      id,
      targets,
      constraints,
      severity,
      messages,
      deactivated,
    }),
    onSome: (pathNode): Shape => ({
      _tag: 'PropertyShape',
      id,
      path: Result.getOrElse(Path.fromRdf(reader.g, pathNode), (failure) =>
        failShapes(`ill-formed sh:path of ${id.key}: ${failure.message}`, id),
      ),
      targets,
      constraints,
      severity,
      messages,
      deactivated,
    }),
  });
};

const parseUnsafe = (dataset: Dataset.Dataset): ShapesGraph => {
  const reader = makeReader(dataset);
  const components = componentDeclarations(reader);
  const candidates = collectCandidates(reader, components);
  const classInstances = MutableHashSet.fromIterable(
    Array.map(Rdfs.instancesOf(dataset, rdfs.Class), (subject) => subject.key),
  );
  const shapes = Array.map(candidates, (id) => parseShape(reader, components, classInstances, id));
  const index = HashMap.fromIterable(shapes.map((shape) => [shape.id.key, shape] as const));
  return { _tag: 'ShapesGraph', dataset, shapes, index };
};

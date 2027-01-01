/**
 * SHACL Core validation (§3–§4): validates a data graph against a shapes
 * graph and produces a `ValidationReport`.
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Validator, ValidationReport } from "@thomasfosterau/effect-rdf/shacl"
 *
 * const program = Effect.gen(function* () {
 *   const report = yield* Validator.validate(dataGraph, shapesGraph)
 *   console.log(ValidationReport.format(report))
 * })
 * ```
 *
 * The `Validator` service pre-compiles a shapes graph once and validates many
 * data graphs against it:
 *
 * ```ts
 * const program = Effect.gen(function* () {
 *   const validator = yield* Validator.Validator
 *   const ok = yield* validator.conforms(dataGraph)
 * }).pipe(Effect.provide(Validator.layer(shapesGraph)))
 * ```
 *
 * @since 0.1.0
 */
import { Dataset, Term, Vocab, Xsd } from '../index.ts';
import * as Array from 'effect/Array';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import { constVoid, identity, pipe } from 'effect/Function';
import * as Iterable from 'effect/Iterable';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Schema from 'effect/Schema';
import * as SchemaIssue from 'effect/SchemaIssue';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { compareTerms } from './internal/compare.ts';
import * as Message from './Message.ts';
import * as Path from './Path.ts';
import * as Shapes from './Shapes.ts';
import * as Sparql from './Sparql.ts';
import * as ValidationReport from './ValidationReport.ts';
import { SH, sh } from './Vocabulary.ts';

/** A string as a JSON string literal, for messages. */
const quote = Schema.encodeSync(Schema.fromJsonString(Schema.String));

const { rdf, rdfs, xsd } = Vocab;

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * Validation reached a shape again for the same focus node while still
 * validating it (a recursive shape). The SHACL specification leaves the
 * validation of recursive shapes undefined.
 *
 * @since 0.1.0
 * @category errors
 */
export class RecursiveShapeError extends Schema.TaggedError<
  RecursiveShapeError,
  { readonly brand: unique symbol }
>()('RecursiveShapeError', {
  message: Schema.String,
  shape: Schema.String,
  focusNode: Schema.String,
}) {}

/**
 * The shapes graph uses a feature this validator cannot evaluate (currently:
 * SHACL-SPARQL constraints and targets when no
 * `Sparql.SparqlConstraintEvaluator` is provided).
 *
 * @since 0.1.0
 * @category errors
 */
export class UnsupportedFeatureError extends Schema.TaggedError<
  UnsupportedFeatureError,
  { readonly brand: unique symbol }
>()('UnsupportedFeatureError', {
  message: Schema.String,
  feature: Schema.String,
  shape: Schema.String,
}) {}

/**
 * The data graph does not conform to the shapes graph (raised by
 * `Validator.check` and `assertConforms`).
 *
 * @since 0.1.0
 * @category errors
 */
export class ConformanceError extends Schema.TaggedError<
  ConformanceError,
  { readonly brand: unique symbol }
>()('ConformanceError', {
  message: Schema.String,
  report: ValidationReport.ValidationReportSchema,
}) {}

/**
 * The errors that can prevent validation from producing a report (SHACL
 * "failures").
 *
 * @since 0.1.0
 * @category errors
 */
export type ValidationError =
  | Shapes.ShapesGraphError
  | RecursiveShapeError
  | UnsupportedFeatureError
  | Sparql.SparqlEvaluationError;

// -----------------------------------------------------------------------------
// Options
// -----------------------------------------------------------------------------

/**
 * Validation options.
 *
 * @since 0.1.0
 * @category models
 */
export interface ValidateOptions {
  /**
   * Validate the union of the data graph and the shapes graph (useful when
   * the data graph declares `sh:shapesGraph`, or the shapes and data live in
   * the same document). Default `false`.
   */
  readonly includeShapesGraph?: boolean;
  /**
   * What to do with SHACL-SPARQL constraints and targets when no
   * `Sparql.SparqlConstraintEvaluator` is provided: `"fail"` (default) fails
   * with an `UnsupportedFeatureError`, `"ignore"` skips them.
   */
  readonly sparql?: 'fail' | 'ignore';
  /**
   * What to do when a shape is (directly or indirectly) validated against a
   * focus node while it is already being validated against the same node:
   * `"fail"` (default) fails with a `RecursiveShapeError`, `"ignore"` treats
   * the recursive reference as conforming.
   */
  readonly recursion?: 'fail' | 'ignore';
  /**
   * Attach the nested results that caused `sh:node`, `sh:not`, `sh:and`,
   * `sh:or`, `sh:xone` and qualified value shape results as `sh:detail`.
   * Default `false`.
   */
  readonly details?: boolean;
}

// -----------------------------------------------------------------------------
// Engine
// -----------------------------------------------------------------------------

type EngineError = RecursiveShapeError | UnsupportedFeatureError | Sparql.SparqlEvaluationError;
type Results = ReadonlyArray<ValidationReport.ValidationResult>;

const langMatches = (tag: string, range: string): boolean => {
  if (tag === '') return false;
  if (range === '*') return true;
  const firstLowerCase = tag.toLowerCase();
  const secondLowerCase = range.toLowerCase();
  return firstLowerCase === secondLowerCase || firstLowerCase.startsWith(`${secondLowerCase}-`);
};

type BasicNodeKind = 'IRI' | 'BlankNode' | 'Literal';

const IRI = Option.some<BasicNodeKind>('IRI');
const BLANK_NODE = Option.some<BasicNodeKind>('BlankNode');
const LITERAL = Option.some<BasicNodeKind>('Literal');

const nodeKindOf = (term: Term.Term): Option.Option<BasicNodeKind> =>
  Term.isNamedNode(term)
    ? IRI
    : Term.isBlankNode(term)
      ? BLANK_NODE
      : Term.isLiteral(term)
        ? LITERAL
        : Option.none();

const matchesNodeKind = (term: Term.Term, kind: Shapes.NodeKind): boolean =>
  Option.exists(nodeKindOf(term), (basicNodeKind) => kind.includes(basicNodeKind));

const hasDatatype = (term: Term.Term, datatype: Term.NamedNode): boolean => {
  if (!Term.isLiteral(term) || term.datatype.value !== datatype.value) return false;
  if (datatype.value === rdf.langString.value || datatype.value === rdf.dirLangString.value)
    return term.language !== '';
  if (term.language !== '') return false;
  return Xsd.isWellFormed(term);
};

const stringValue = (term: Term.Term): Option.Option<string> =>
  Term.isNamedNode(term) || Term.isLiteral(term) ? Option.some(term.value) : Option.none();

/** Whether a value node has no string value, or one that fails `ok`. */
const failsString = (term: Term.Term, ok: (s: string) => boolean): boolean =>
  !Option.exists(stringValue(term), ok);

const show = (term: Term.Term) => term.key;

/** A high surrogate and the code unit after it: one code point. */
const surrogatePair = /[\uD800-\uDBFF][\s\S]/g;

/** The length of a string in Unicode code points (as XPath `fn:string-length`). */
const codePointLength = (text: string): number => text.replace(surrogatePair, '_').length;

type Sign = -1 | 0 | 1;

/** Whether `a` and `b` are comparable and their order satisfies `ok`. */
const ordered = (
  firstTerm: Term.Term,
  secondTerm: Term.Term,
  ok: (sign: Sign) => boolean,
): boolean => Option.exists(compareTerms(firstTerm, secondTerm), ok);

const defaultMessage = (constraint: Shapes.Constraint, value: Option.Option<Term.Term>): string => {
  const match = Option.match(value, {
    onNone: () => 'Value',
    onSome: (term) => `Value ${show(term)}`,
  });
  return Match.value(constraint)
    .pipe(
      Match.tag('Class', (current) => `${match} is not an instance of ${show(current.class)}`),
      Match.tag(
        'Datatype',
        (datatype) => `${match} does not have datatype ${show(datatype.datatype)}`,
      ),
      Match.tag(
        'NodeKind',
        (nodeKind) => `${match} does not have node kind sh:${nodeKind.nodeKind}`,
      ),
      Match.tag('MinCount', (minCount) => `Less than ${minCount.minCount} values`),
      Match.tag('MaxCount', (maxCount) => `More than ${maxCount.maxCount} values`),
      Match.tag(
        'MinExclusive',
        (minExclusive) => `${match} is not greater than ${show(minExclusive.value)}`,
      ),
      Match.tag(
        'MinInclusive',
        (minInclusive) => `${match} is not greater than or equal to ${show(minInclusive.value)}`,
      ),
      Match.tag(
        'MaxExclusive',
        (maxExclusive) => `${match} is not less than ${show(maxExclusive.value)}`,
      ),
      Match.tag(
        'MaxInclusive',
        (maxInclusive) => `${match} is not less than or equal to ${show(maxInclusive.value)}`,
      ),
      Match.tag(
        'MinLength',
        (minLength) => `${match} is shorter than ${minLength.minLength} characters`,
      ),
      Match.tag(
        'MaxLength',
        (maxLength) => `${match} is longer than ${maxLength.maxLength} characters`,
      ),
      Match.tag(
        'Pattern',
        (pattern) => `${match} does not match pattern ${quote(pattern.pattern)}`,
      ),
      Match.tag(
        'LanguageIn',
        (languageIn) =>
          `${match} does not have a language tag in [${languageIn.languages.join(', ')}]`,
      ),
      Match.tag('UniqueLang', () => 'Language tag used by more than one value'),
      Match.tag(
        'Equals',
        (equals) => `${match} is not equal to the values of ${show(equals.predicate)}`,
      ),
      Match.tag(
        'Disjoint',
        (disjoint) => `${match} is also a value of ${show(disjoint.predicate)}`,
      ),
      Match.tag(
        'LessThan',
        (lessThan) => `${match} is not less than the values of ${show(lessThan.predicate)}`,
      ),
      Match.tag(
        'LessThanOrEquals',
        (lessThanOrEquals) =>
          `${match} is not less than or equal to the values of ${show(lessThanOrEquals.predicate)}`,
      ),
    )
    .pipe(
      Match.tag('Not', (not) => `${match} conforms to the negated shape ${show(not.shape)}`),
      Match.tag('And', () => `${match} does not conform to all of the shapes`),
      Match.tag('Or', () => `${match} does not conform to any of the shapes`),
      Match.tag('Xone', () => `${match} does not conform to exactly one of the shapes`),
      Match.tag('Node', (node) => `${match} does not conform to shape ${show(node.shape)}`),
      Match.tag(
        'Property',
        (property) => `${match} does not conform to property shape ${show(property.shape)}`,
      ),
      Match.tag(
        'QualifiedMinCount',
        (qualifiedMinCount) =>
          `Less than ${qualifiedMinCount.count} values conform to shape ${show(qualifiedMinCount.shape)}`,
      ),
      Match.tag(
        'QualifiedMaxCount',
        (qualifiedMaxCount) =>
          `More than ${qualifiedMaxCount.count} values conform to shape ${show(qualifiedMaxCount.shape)}`,
      ),
      Match.tag(
        'Closed',
        () =>
          `Predicate is not allowed by the closed shape (value ${Option.match(value, { onNone: () => '', onSome: show })})`,
      ),
      Match.tag('HasValue', (hasValue) => `Missing expected value ${show(hasValue.value)}`),
      Match.tag('In', () => `${match} is not one of the allowed values`),
      Match.tag('Sparql', 'Component', () => `${match} violates a SPARQL-based constraint`),
      Match.exhaustive,
    );
};

const integer = (count: number) => Term.literal(String(count), xsd.integer);
const boolean = (flag: boolean) => Term.literal(String(flag), xsd.boolean);
const listText = (terms: ReadonlyArray<Term.Term>) =>
  Term.literal(terms.map(Message.display).join(', '));

/** The parameter values of a core constraint by parameter name (for message templates). */
const coreParameters = (
  constraint: Shapes.Constraint,
): ReadonlyArray<readonly [string, Term.Term]> => {
  return Match.value(constraint)
    .pipe(
      Match.withReturnType<ReadonlyArray<readonly [string, Term.Term]>>(),
      Match.tag('Class', (current) => [['class', current.class]]),
      Match.tag('Datatype', (datatype) => [['datatype', datatype.datatype]]),
      Match.tag('NodeKind', (nodeKind) => [['nodeKind', Term.namedNode(SH + nodeKind.nodeKind)]]),
      Match.tag('MinCount', (minCount) => [['minCount', integer(minCount.minCount)]]),
      Match.tag('MaxCount', (maxCount) => [['maxCount', integer(maxCount.maxCount)]]),
      Match.tag('MinExclusive', (minExclusive) => [['minExclusive', minExclusive.value]]),
      Match.tag('MinInclusive', (minInclusive) => [['minInclusive', minInclusive.value]]),
      Match.tag('MaxExclusive', (maxExclusive) => [['maxExclusive', maxExclusive.value]]),
      Match.tag('MaxInclusive', (maxInclusive) => [['maxInclusive', maxInclusive.value]]),
      Match.tag('MinLength', (minLength) => [['minLength', integer(minLength.minLength)]]),
      Match.tag('MaxLength', (maxLength) => [['maxLength', integer(maxLength.maxLength)]]),
      Match.tag('Pattern', (pattern) => [
        ['pattern', Term.literal(pattern.pattern)],
        ['flags', Term.literal(pattern.flags)],
      ]),
      Match.tag('LanguageIn', (languageIn) => [
        ['languageIn', Term.literal(languageIn.languages.join(', '))],
      ]),
      Match.tag('UniqueLang', () => [['uniqueLang', boolean(true)]]),
      Match.tag('Equals', (equals) => [['equals', equals.predicate]]),
      Match.tag('Disjoint', (disjoint) => [['disjoint', disjoint.predicate]]),
      Match.tag('LessThan', (lessThan) => [['lessThan', lessThan.predicate]]),
      Match.tag('LessThanOrEquals', (lessThanOrEquals) => [
        ['lessThanOrEquals', lessThanOrEquals.predicate],
      ]),
    )
    .pipe(
      Match.tag('Not', (not) => [['not', not.shape]]),
      Match.tag('And', (and) => [['and', listText(and.shapes)]]),
      Match.tag('Or', (current) => [['or', listText(current.shapes)]]),
      Match.tag('Xone', (xone) => [['xone', listText(xone.shapes)]]),
      Match.tag('Node', (node) => [['node', node.shape]]),
      Match.tag('Property', (property) => [['property', property.shape]]),
      Match.tag('QualifiedMinCount', (qualifiedMinCount) => [
        ['qualifiedValueShape', qualifiedMinCount.shape],
        ['qualifiedMinCount', integer(qualifiedMinCount.count)],
        ['qualifiedValueShapesDisjoint', boolean(qualifiedMinCount.disjoint)],
      ]),
      Match.tag('QualifiedMaxCount', (qualifiedMaxCount) => [
        ['qualifiedValueShape', qualifiedMaxCount.shape],
        ['qualifiedMaxCount', integer(qualifiedMaxCount.count)],
        ['qualifiedValueShapesDisjoint', boolean(qualifiedMaxCount.disjoint)],
      ]),
      Match.tag('Closed', (closed) => [
        ['closed', boolean(true)],
        ['ignoredProperties', listText(closed.ignoredProperties)],
      ]),
      Match.tag('HasValue', (hasValue) => [['hasValue', hasValue.value]]),
      Match.tag('In', (current) => [['in', listText(current.values)]]),
      Match.tag('Sparql', () => []),
      Match.tag('Component', (componentConstraint) =>
        componentConstraint.parameters.map(
          (parameter) => [Message.localName(parameter.path), parameter.value] as const,
        ),
      ),
      Match.exhaustive,
    );
};

/** The `path` variable of message templates: the predicate, or the path in SPARQL syntax. */
const pathTerm = (path: Path.Path): Term.Term =>
  Predicate.isTagged(path, 'PredicatePath') ? path.predicate : Term.literal(Path.toSparql(path));

/** Substitutes `{?var}` / `{$var}` placeholders of result messages. */
const substituteMessages = (
  messages: ReadonlyArray<Term.Literal>,
  lookup: (name: string) => Option.Option<Term.Term>,
): ReadonlyArray<Term.Literal> => messages.map((message) => Message.substitute(message, lookup));

/** The value of the last parameter of that name. */
const parameterNamed = (
  parameters: ReadonlyArray<readonly [string, Term.Term]>,
  name: string,
): Option.Option<Term.Term> =>
  Option.map(
    Array.findLast(parameters, ([text]) => text === name),
    ([, term]) => term,
  );

/** The built-in template variables `this`, `value` and `path`. */
const builtinVariable = (
  name: string,
  focus: Term.Term,
  value: Option.Option<Term.Term>,
  resultPath: Option.Option<Path.Path>,
): Option.Option<Option.Option<Term.Term>> =>
  Match.value(name).pipe(
    Match.withReturnType<Option.Option<Option.Option<Term.Term>>>(),
    Match.when('this', () => Option.some(Option.some(focus))),
    Match.when('value', () => Option.some(value)),
    Match.when('path', () => Option.some(Option.map(resultPath, pathTerm))),
    Match.orElse(() => Option.none()),
  );

interface Engine {
  readonly validateShape: (
    shape: Shapes.Shape,
    focus: Term.GroundTerm,
  ) => Effect.Effect<Results, EngineError>;
  readonly focusNodes: (
    shape: Shapes.Shape,
  ) => Effect.Effect<ReadonlyArray<Term.GroundTerm>, EngineError>;
}

/** Checks one constraint of a shape for a focus node and its value nodes. */
type Check = (
  focus: Term.GroundTerm,
  valueNodes: ReadonlyArray<Term.GroundTerm>,
) => Effect.Effect<Results, EngineError>;

const noValue = Option.none<Term.GroundTerm>();

type Keys = MutableHashSet.MutableHashSet<string>;

const keysOf = (terms: ReadonlyArray<Term.Term>): Keys =>
  MutableHashSet.fromIterable(Array.map(terms, (term) => term.key));

/** Ground terms by their N-Triples form, in insertion order. */
type Nodes = MutableHashMap.MutableHashMap<string, Term.GroundTerm>;

const addNew = (out: Nodes) => (groundTerm: Term.GroundTerm) => {
  if (!MutableHashMap.has(out, groundTerm.key)) MutableHashMap.set(out, groundTerm.key, groundTerm);
};

const valuesOf = (nodes: Nodes): ReadonlyArray<Term.GroundTerm> =>
  Array.fromIterable(MutableHashMap.values(nodes));

/** Number of value nodes conforming to each member shape, for `sh:and` / `sh:or` / `sh:xone`. */
type LogicalTest = (conforming: number, members: number) => boolean;

const andFails: LogicalTest = (conforming, members) => conforming < members;
const orFails: LogicalTest = (conforming) => conforming === 0;
const xoneFails: LogicalTest = (conforming) => conforming !== 1;

const makeEngine = (
  data: Dataset.Dataset,
  shapes: Shapes.ShapesGraph,
  options: ValidateOptions,
  evaluator: Option.Option<Sparql.SparqlConstraintEvaluator['Service']>,
): Engine => {
  const memo = MutableHashMap.empty<string, Results>();
  const active: Keys = MutableHashSet.empty();
  const superClassCache = MutableHashMap.empty<string, Keys>();
  const checks = new WeakMap<Shapes.Shape, ReadonlyArray<Check>>();
  const withDetails = options.details === true;

  // -- RDFS reasoning (SHACL instances / SHACL types, §1.5) ------------------
  const computeSuperClasses = (cls: Term.GroundTerm): Keys => {
    const seen: Keys = MutableHashSet.make(cls.key);
    const unseen = (sup: Term.GroundTerm): boolean => {
      if (MutableHashSet.has(seen, sup.key)) return false;
      MutableHashSet.add(seen, sup.key);
      return true;
    };
    const nextLevel = (
      frontier: ReadonlyArray<Term.GroundTerm>,
    ): Option.Option<readonly [void, ReadonlyArray<Term.GroundTerm>]> =>
      Array.isReadonlyArrayEmpty(frontier)
        ? Option.none()
        : Option.some([
            undefined,
            Array.flatMap(frontier, (groundTerm) =>
              Term.isLiteral(groundTerm)
                ? []
                : Array.filter(Dataset.objectsOf(data, groundTerm, rdfs.subClassOf), unseen),
            ),
          ]);
    Iterable.forEach(
      Iterable.unfold<ReadonlyArray<Term.GroundTerm>, void>([cls], nextLevel),
      constVoid,
    );
    MutableHashMap.set(superClassCache, cls.key, seen);
    return seen;
  };
  const superClassesOf = (cls: Term.GroundTerm): Keys =>
    Option.getOrElse(MutableHashMap.get(superClassCache, cls.key), () => computeSuperClasses(cls));
  const isInstanceOf = (node: Term.GroundTerm, cls: Term.Term): boolean =>
    !Term.isLiteral(node) &&
    Dataset.objectsOf(data, node, rdf.type).some((target) =>
      MutableHashSet.has(superClassesOf(target), cls.key),
    );
  const instancesOf = (cls: Term.Resource): ReadonlyArray<Term.GroundTerm> => {
    const out: Nodes = MutableHashMap.empty();
    Array.forEach(Dataset.match(data, { predicate: rdf.type }), (quad) => {
      if (
        !MutableHashMap.has(out, quad.subject.key) &&
        MutableHashSet.has(superClassesOf(quad.object), cls.key)
      )
        MutableHashMap.set(out, quad.subject.key, quad.subject);
    });
    return valuesOf(out);
  };

  const objectsOf = (
    groundTerm: Term.GroundTerm,
    namedNode: Term.NamedNode,
  ): ReadonlyArray<Term.GroundTerm> =>
    Term.isLiteral(groundTerm) ? [] : Dataset.objectsOf(data, groundTerm, namedNode);

  const shapeById = (id: Shapes.ShapeId): Shapes.Shape =>
    Option.getOrElse(Shapes.get(shapes, id), (): Shapes.Shape => ({
      _tag: 'NodeShape',
      id,
      targets: [],
      constraints: [],
      severity: sh.Violation,
      messages: [],
      deactivated: false,
    }));

  const unsupported = (shape: Shapes.Shape, feature: string): Effect.Effect<Results, EngineError> =>
    options.sparql === 'ignore'
      ? Effect.succeed([])
      : Effect.fail(
          new UnsupportedFeatureError({
            message: `${feature} used by shape ${shape.id.key} requires a SparqlConstraintEvaluator`,
            feature,
            shape: shape.id.key,
          }),
        );

  const recursive = (
    shape: Shapes.Shape,
    focus: Term.GroundTerm,
  ): Effect.Effect<Results, EngineError> =>
    options.recursion === 'ignore'
      ? Effect.succeed([])
      : Effect.fail(
          new RecursiveShapeError({
            message: `shape ${shape.id.key} is recursive for focus node ${focus.key}`,
            shape: shape.id.key,
            focusNode: focus.key,
          }),
        );

  const validateShape = (
    shape: Shapes.Shape,
    focus: Term.GroundTerm,
  ): Effect.Effect<Results, EngineError> =>
    Effect.suspend(() => {
      if (shape.deactivated) return Effect.succeed([]);
      const key = `${shape.id.key} ${focus.key}`;
      const cached = MutableHashMap.get(memo, key);
      if (Option.isSome(cached)) return Effect.succeed(cached.value);
      if (MutableHashSet.has(active, key)) return recursive(shape, focus);
      MutableHashSet.add(active, key);
      const valueNodes = Predicate.isTagged(shape, 'PropertyShape')
        ? Path.evaluate(data, focus, shape.path)
        : [focus];
      return Effect.forEach(checksOf(shape), (check) => check(focus, valueNodes), {
        concurrency: 1,
      }).pipe(
        Effect.map((rs) => {
          const results = rs.flat();
          MutableHashSet.remove(active, key);
          MutableHashMap.set(memo, key, results);
          return results;
        }),
      );
    });

  const conforms = (
    id: Shapes.ShapeId,
    node: Term.GroundTerm,
  ): Effect.Effect<boolean, EngineError> =>
    Effect.map(validateShape(shapeById(id), node), (rs) => Array.isReadonlyArrayEmpty(rs));

  const nestedResults = (id: Shapes.ShapeId, groundTerm: Term.GroundTerm) =>
    validateShape(shapeById(id), groundTerm);

  const makeCheck = (shape: Shapes.Shape, constraint: Shapes.Constraint): Check => {
    const component = Shapes.componentOf(constraint);
    const shapePath = Predicate.isTagged(shape, 'PropertyShape')
      ? Option.some(shape.path)
      : Option.none<Path.Path>();
    const parameters = coreParameters(constraint);
    const scopeOf = (focus: Term.GroundTerm, valueNodes: ReadonlyArray<Term.GroundTerm>) => {
      const result = (
        value: Option.Option<Term.GroundTerm>,
        extra: { readonly path?: Path.Path; readonly details?: Results } = {},
      ) => {
        const resultPath = extra.path === undefined ? shapePath : Option.some(extra.path);
        return ValidationReport.makeResult({
          focusNode: focus,
          sourceShape: shape.id,
          sourceConstraintComponent: component,
          severity: shape.severity,
          resultPath,
          value,
          messages: Array.isReadonlyArrayNonEmpty(shape.messages)
            ? substituteMessages(shape.messages, (name) =>
                Option.getOrElse(builtinVariable(name, focus, value, resultPath), () =>
                  parameterNamed(parameters, name),
                ),
              )
            : [Term.literal(defaultMessage(constraint, value))],
          details: withDetails ? (extra.details ?? []) : [],
        });
      };
      const each = (failed: (v: Term.GroundTerm) => boolean): Results =>
        valueNodes.filter(failed).map((valueNode) => result(Option.some(valueNode)));
      const logical = (members: ReadonlyArray<Shapes.ShapeId>, fails: LogicalTest) =>
        Effect.map(
          Effect.forEach(
            valueNodes,
            (valueNode) =>
              Effect.map(
                Effect.forEach(members, (member) => nestedResults(member, valueNode), {
                  concurrency: 1,
                }),
                (nested) => {
                  const conforming = nested.filter((rs) => Array.isReadonlyArrayEmpty(rs)).length;
                  return fails(conforming, members.length)
                    ? [result(Option.some(valueNode), { details: nested.flat() })]
                    : [];
                },
              ),
            { concurrency: 1 },
          ),
          (perNode) => perNode.flat(),
        );
      // A value node counts when it conforms to the qualified shape and, with
      // `sh:qualifiedValueShapesDisjoint`, to none of the sibling shapes.
      const qualifiedCount = (current: {
        readonly shape: Shapes.ShapeId;
        readonly disjoint: boolean;
        readonly siblings: ReadonlyArray<Shapes.ShapeId>;
      }) =>
        Effect.map(
          Effect.filter(valueNodes, (groundTerm) =>
            Effect.filterOrElse(
              conforms(current.shape, groundTerm),
              (ok) => !ok || !current.disjoint,
              () =>
                Effect.map(
                  Effect.findFirst(current.siblings, (shapeId) => conforms(shapeId, groundTerm)),
                  Option.isNone,
                ),
            ),
          ),
          (counted) => counted.length,
        );
      const lessThan = (predicate: Term.NamedNode, ok: (sign: Sign) => boolean) =>
        Effect.sync(() => {
          const others = objectsOf(focus, predicate);
          return Array.flatMap(valueNodes, (valueNode) =>
            Array.map(
              Array.filter(others, (other) => !ordered(valueNode, other, ok)),
              () => result(Option.some(valueNode)),
            ),
          );
        });

      return { focus, valueNodes, result, each, logical, qualifiedCount, lessThan };
    };

    const check = Match.value(constraint)
      .pipe(
        Match.withReturnType<
          (scope: ReturnType<typeof scopeOf>) => Effect.Effect<Results, EngineError>
        >(),
        Match.tag(
          'Class',
          (current) =>
            ({ each }) =>
              Effect.sync(() => each((groundTerm) => !isInstanceOf(groundTerm, current.class))),
        ),
        Match.tag(
          'Datatype',
          (datatype) =>
            ({ each }) =>
              Effect.sync(() => each((groundTerm) => !hasDatatype(groundTerm, datatype.datatype))),
        ),
        Match.tag(
          'NodeKind',
          (nodeKind) =>
            ({ each }) =>
              Effect.sync(() =>
                each((groundTerm) => !matchesNodeKind(groundTerm, nodeKind.nodeKind)),
              ),
        ),
        Match.tag(
          'MinCount',
          (minCount) =>
            ({ valueNodes, result }) =>
              Effect.sync(() => (valueNodes.length < minCount.minCount ? [result(noValue)] : [])),
        ),
        Match.tag(
          'MaxCount',
          (maxCount) =>
            ({ valueNodes, result }) =>
              Effect.sync(() => (valueNodes.length > maxCount.maxCount ? [result(noValue)] : [])),
        ),
        Match.tag(
          'MinExclusive',
          (minExclusive) =>
            ({ each }) =>
              Effect.sync(() =>
                each(
                  (groundTerm) => !ordered(groundTerm, minExclusive.value, (sign) => sign === 1),
                ),
              ),
        ),
        Match.tag(
          'MinInclusive',
          (minInclusive) =>
            ({ each }) =>
              Effect.sync(() =>
                each(
                  (groundTerm) => !ordered(groundTerm, minInclusive.value, (sign) => sign !== -1),
                ),
              ),
        ),
        Match.tag(
          'MaxExclusive',
          (maxExclusive) =>
            ({ each }) =>
              Effect.sync(() =>
                each(
                  (groundTerm) => !ordered(groundTerm, maxExclusive.value, (sign) => sign === -1),
                ),
              ),
        ),
        Match.tag(
          'MaxInclusive',
          (maxInclusive) =>
            ({ each }) =>
              Effect.sync(() =>
                each(
                  (groundTerm) => !ordered(groundTerm, maxInclusive.value, (sign) => sign !== 1),
                ),
              ),
        ),
        Match.tag(
          'MinLength',
          (minLength) =>
            ({ each }) =>
              Effect.sync(() =>
                each((groundTerm) =>
                  failsString(groundTerm, (text) => codePointLength(text) >= minLength.minLength),
                ),
              ),
        ),
        Match.tag(
          'MaxLength',
          (maxLength) =>
            ({ each }) =>
              Effect.sync(() =>
                each((groundTerm) =>
                  failsString(groundTerm, (text) => codePointLength(text) <= maxLength.maxLength),
                ),
              ),
        ),
        Match.tag(
          'Pattern',
          (pattern) =>
            ({ each }) =>
              Effect.sync(() =>
                each((groundTerm) => failsString(groundTerm, (text) => pattern.test(text))),
              ),
        ),
        Match.tag(
          'LanguageIn',
          (languageIn) =>
            ({ each }) =>
              Effect.sync(() =>
                each(
                  (groundTerm) =>
                    !Term.isLiteral(groundTerm) ||
                    !languageIn.languages.some((range) => langMatches(groundTerm.language, range)),
                ),
              ),
        ),
        Match.tag(
          'UniqueLang',
          () =>
            ({ valueNodes, result }) =>
              Effect.sync(() => {
                const languages = Array.flatMap(valueNodes, (valueNode) =>
                  Term.isLiteral(valueNode) && valueNode.language !== ''
                    ? [valueNode.language.toLowerCase()]
                    : [],
                );
                return Array.map(
                  Array.filter(
                    Record.values(Array.groupBy(languages, identity)),
                    (value) => value.length > 1,
                  ),
                  () => result(noValue),
                );
              }),
        ),
        Match.tag(
          'Equals',
          (equals) =>
            ({ focus, valueNodes, result }) =>
              Effect.sync(() => {
                const others = objectsOf(focus, equals.predicate);
                const otherKeys = keysOf(others);
                const valueKeys = keysOf(valueNodes);
                return [
                  ...valueNodes
                    .filter((valueNode) => !MutableHashSet.has(otherKeys, valueNode.key))
                    .map((valueNode) => result(Option.some(valueNode))),
                  ...others
                    .filter((other) => !MutableHashSet.has(valueKeys, other.key))
                    .map((other) => result(Option.some(other))),
                ];
              }),
        ),
        Match.tag(
          'Disjoint',
          (disjoint) =>
            ({ focus, each }) =>
              Effect.sync(() => {
                const otherKeys = keysOf(objectsOf(focus, disjoint.predicate));
                return each((groundTerm) => MutableHashSet.has(otherKeys, groundTerm.key));
              }),
        ),
        Match.tag(
          'LessThan',
          (current) =>
            ({ lessThan }) =>
              lessThan(current.predicate, (sign) => sign === -1),
        ),
        Match.tag(
          'LessThanOrEquals',
          (lessThanOrEquals) =>
            ({ lessThan }) =>
              lessThan(lessThanOrEquals.predicate, (sign) => sign !== 1),
        ),
        Match.tag(
          'Not',
          (not) =>
            ({ valueNodes, result }) =>
              Effect.gen(function* () {
                const conforming = yield* Effect.filter(valueNodes, (groundTerm) =>
                  conforms(not.shape, groundTerm),
                );

                return conforming.map((groundTerm) => result(Option.some(groundTerm)));
              }),
        ),
      )
      .pipe(
        Match.tag(
          'And',
          (and) =>
            ({ logical }) =>
              logical(and.shapes, andFails),
        ),
        Match.tag(
          'Or',
          (current) =>
            ({ logical }) =>
              logical(current.shapes, orFails),
        ),
        Match.tag(
          'Xone',
          (xone) =>
            ({ logical }) =>
              logical(xone.shapes, xoneFails),
        ),
        Match.tag(
          'Node',
          (node) =>
            ({ valueNodes, result }) =>
              Effect.gen(function* () {
                const nested = node.shape;
                const perNode = yield* Effect.forEach(
                  valueNodes,
                  (valueNode) =>
                    Effect.map(nestedResults(nested, valueNode), (rs) =>
                      Array.isReadonlyArrayNonEmpty(rs)
                        ? [result(Option.some(valueNode), { details: rs })]
                        : [],
                    ),
                  { concurrency: 1 },
                );

                return perNode.flat();
              }),
        ),
        Match.tag(
          'Property',
          (current) =>
            ({ valueNodes }) =>
              Effect.gen(function* () {
                const property = shapeById(current.shape);
                const perNode = yield* Effect.forEach(
                  valueNodes,
                  (valueNode) => validateShape(property, valueNode),
                  {
                    concurrency: 1,
                  },
                );

                return perNode.flat();
              }),
        ),
        Match.tag(
          'QualifiedMinCount',
          (qualifiedMinCount) =>
            ({ result, qualifiedCount }) =>
              Effect.map(qualifiedCount(qualifiedMinCount), (count) =>
                count < qualifiedMinCount.count ? [result(noValue)] : [],
              ),
        ),
        Match.tag(
          'QualifiedMaxCount',
          (qualifiedMaxCount) =>
            ({ result, qualifiedCount }) =>
              Effect.map(qualifiedCount(qualifiedMaxCount), (count) =>
                count > qualifiedMaxCount.count ? [result(noValue)] : [],
              ),
        ),
        Match.tag(
          'Closed',
          (closed) =>
            ({ valueNodes, result }) =>
              Effect.sync(() => {
                const allowed = keysOf(closed.allowedProperties);
                return Array.flatMap(valueNodes, (valueNode) =>
                  Term.isLiteral(valueNode)
                    ? []
                    : Array.flatMap(Dataset.match(data, { subject: valueNode }), (quad) =>
                        MutableHashSet.has(allowed, quad.predicate.key)
                          ? []
                          : [
                              result(Option.some(quad.object), {
                                path: Path.predicate(quad.predicate),
                              }),
                            ],
                      ),
                );
              }),
        ),
        Match.tag(
          'HasValue',
          (hasValue) =>
            ({ valueNodes, result }) =>
              Effect.sync(() =>
                valueNodes.some((valueNode) => valueNode.key === hasValue.value.key)
                  ? []
                  : [result(noValue)],
              ),
        ),
        Match.tag(
          'In',
          (current) =>
            ({ each }) =>
              Effect.sync(() => {
                const allowed = keysOf(current.values);
                return each((groundTerm) => !MutableHashSet.has(allowed, groundTerm.key));
              }),
        ),
        Match.tag(
          'Sparql',
          'Component',
          (current) =>
            ({ focus, valueNodes }) =>
              Effect.gen(function* () {
                if (Option.isNone(evaluator)) {
                  return yield* unsupported(
                    shape,
                    Predicate.isTagged(current, 'Sparql')
                      ? 'sh:sparql'
                      : `constraint component ${current.component.key}`,
                  );
                }
                const violations = yield* evaluator.value.evaluateConstraint({
                  dataGraph: data,
                  shapesGraph: shapes,
                  shape,
                  constraint: current,
                  focusNode: focus,
                  valueNodes,
                });

                return violations.map((violation) => {
                  const focusNode = violation.focusNode ?? focus;
                  const value = Option.fromNullishOr(violation.value);
                  const resultPath =
                    violation.path !== undefined ? Option.some(violation.path) : shapePath;
                  const lookup = (name: string): Option.Option<Term.Term> =>
                    pipe(
                      Option.flatMap(Option.fromNullishOr(violation.bindings), (hashMap) =>
                        HashMap.get(hashMap, name),
                      ),
                      Option.orElse(() => parameterNamed(parameters, name)),
                      Option.orElse(() =>
                        Option.flatten(builtinVariable(name, focusNode, value, resultPath)),
                      ),
                    );
                  const templates =
                    violation.messages !== undefined &&
                    Array.isReadonlyArrayNonEmpty(violation.messages)
                      ? violation.messages
                      : shape.messages;
                  return ValidationReport.makeResult({
                    focusNode,
                    sourceShape: shape.id,
                    sourceConstraintComponent: component,
                    sourceConstraint: Predicate.isTagged(current, 'Sparql')
                      ? Option.some(current.node)
                      : Option.none(),
                    severity: violation.severity ?? shape.severity,
                    resultPath,
                    value,
                    messages: Array.isReadonlyArrayNonEmpty(templates)
                      ? substituteMessages(templates, lookup)
                      : [Term.literal(defaultMessage(current, value))],
                  });
                });
              }),
        ),
        Match.exhaustive,
      );

    return (focus, valueNodes) => check(scopeOf(focus, valueNodes));
  };

  /** The checks of a shape's constraints, made once for all of its focus nodes. */
  const checksOf = (shape: Shapes.Shape): ReadonlyArray<Check> => {
    const known = checks.get(shape);
    if (known !== undefined) return known;
    const made = shape.constraints.map((constraint) => makeCheck(shape, constraint));
    checks.set(shape, made);
    return made;
  };

  const focusNodes = Effect.fnUntraced(function* (
    shape: Shapes.Shape,
  ): Effect.fn.Return<ReadonlyArray<Term.GroundTerm>, EngineError> {
    const out: Nodes = MutableHashMap.empty();
    const add = addNew(out);
    yield* Effect.forEach(
      shape.targets,
      Effect.fnUntraced(function* (target) {
        yield* Match.value(target).pipe(
          Match.tag('TargetNode', (targetNode) => Effect.sync(() => add(targetNode.node))),
          Match.tag('TargetClass', (targetClass) =>
            Effect.sync(() => Array.forEach(instancesOf(targetClass.class), add)),
          ),
          Match.tag('TargetSubjectsOf', (targetSubjectsOf) =>
            Effect.sync(() =>
              Array.forEach(
                Dataset.match(data, { predicate: targetSubjectsOf.predicate }),
                (quad) => add(quad.subject),
              ),
            ),
          ),
          Match.tag('TargetObjectsOf', (targetObjectsOf) =>
            Effect.sync(() =>
              Array.forEach(Dataset.match(data, { predicate: targetObjectsOf.predicate }), (quad) =>
                add(quad.object),
              ),
            ),
          ),
          Match.tag('SparqlTarget', (sparqlTarget) =>
            Option.match(evaluator, {
              onNone: () => unsupported(shape, 'sh:target'),
              onSome: (ev) =>
                Effect.map(
                  ev.selectTargets({
                    dataGraph: data,
                    shapesGraph: shapes,
                    shape,
                    target: sparqlTarget.node,
                  }),
                  (nodes) => Array.forEach(nodes, add),
                ),
            }),
          ),
          Match.exhaustive,
        );
      }),
      { concurrency: 1, discard: true },
    );

    return valuesOf(out);
  });

  return { validateShape, focusNodes };
};

const resolveShapes = (
  shapes: Dataset.Dataset | Shapes.ShapesGraph,
): Effect.Effect<Shapes.ShapesGraph, Shapes.ShapesGraphError> =>
  Shapes.isShapesGraph(shapes) ? Effect.succeed(shapes) : Shapes.parse(shapes);

// -----------------------------------------------------------------------------
// API
// -----------------------------------------------------------------------------

/** Parses the shapes graph (if needed) and builds the engine over the data graph. */
const prepare = Effect.fnUntraced(function* (
  dataGraph: Dataset.Dataset,
  shapesGraph: Dataset.Dataset | Shapes.ShapesGraph,
  options: ValidateOptions,
) {
  const shapes = yield* resolveShapes(shapesGraph);
  const data =
    options.includeShapesGraph === true ? Dataset.union(dataGraph, shapes.dataset) : dataGraph;
  const evaluator = yield* Effect.serviceOption(Sparql.SparqlConstraintEvaluator);

  return { shapes, engine: makeEngine(data, shapes, options, evaluator) };
});

/**
 * Validates a data graph against a shapes graph (either an RDF dataset, which
 * is parsed first, or a pre-parsed `Shapes.ShapesGraph`).
 *
 * SPARQL-based constraints and targets are delegated to a
 * `Sparql.SparqlConstraintEvaluator` when one is present in the context.
 *
 * @since 0.1.0
 * @category validation
 */
export const validate: (
  dataGraph: Dataset.Dataset,
  shapesGraph: Dataset.Dataset | Shapes.ShapesGraph,
  options?: ValidateOptions,
) => Effect.Effect<ValidationReport.ValidationReport, ValidationError> = Effect.fn(
  'Shacl.validate',
)(function* (dataGraph, shapesGraph, options = {}) {
  const { shapes, engine } = yield* prepare(dataGraph, shapesGraph, options);
  yield* Effect.annotateCurrentSpan({
    'shacl.shapes': shapes.shapes.length,
    'rdf.quads': dataGraph.size,
  });
  const perShape = yield* Effect.forEach(
    shapes.shapes,
    (shape) =>
      shape.deactivated || Array.isReadonlyArrayEmpty(shape.targets)
        ? Effect.succeed<ReadonlyArray<ValidationReport.ValidationResult>>([])
        : Effect.flatMap(engine.focusNodes(shape), (foci) =>
            Effect.map(
              Effect.forEach(foci, (focus) => engine.validateShape(shape, focus), {
                concurrency: 1,
              }),
              (rs) => rs.flat(),
            ),
          ),
    { concurrency: 1 },
  );
  const report = ValidationReport.make(perShape.flat());
  yield* Effect.annotateCurrentSpan({
    'shacl.results': report.results.length,
    'shacl.conforms': report.conforms,
  });

  return report;
});

/**
 * Validates a single focus node against one shape of a shapes graph,
 * ignoring targets.
 *
 * @since 0.1.0
 * @category validation
 */
export const validateNode: (
  dataGraph: Dataset.Dataset,
  shapesGraph: Dataset.Dataset | Shapes.ShapesGraph,
  shape: Shapes.ShapeId,
  focusNode: Term.GroundTerm,
  options?: ValidateOptions,
) => Effect.Effect<ValidationReport.ValidationReport, ValidationError> = Effect.fnUntraced(
  function* (dataGraph, shapesGraph, shapeId, focusNode, options = {}) {
    const { shapes, engine } = yield* prepare(dataGraph, shapesGraph, options);

    const shape = Option.getOrUndefined(Shapes.get(shapes, shapeId));
    if (shape === undefined) return ValidationReport.make([]);
    return ValidationReport.make(yield* engine.validateShape(shape, focusNode));
  },
);

/**
 * Whether a data graph conforms to a shapes graph.
 *
 * @since 0.1.0
 * @category validation
 */
export const conforms = (
  dataGraph: Dataset.Dataset,
  shapesGraph: Dataset.Dataset | Shapes.ShapesGraph,
  options?: ValidateOptions,
): Effect.Effect<boolean, ValidationError> =>
  Effect.map(
    validate(dataGraph, shapesGraph, options),
    (validationReport) => validationReport.conforms,
  );

/**
 * Validates and fails with a `ConformanceError` (carrying the report) when
 * the data graph does not conform; succeeds with the data graph otherwise.
 *
 * @since 0.1.0
 * @category validation
 */
export const assertConforms = (
  dataGraph: Dataset.Dataset,
  shapesGraph: Dataset.Dataset | Shapes.ShapesGraph,
  options?: ValidateOptions,
): Effect.Effect<Dataset.Dataset, ValidationError | ConformanceError> =>
  Effect.flatMap(validate(dataGraph, shapesGraph, options), (report) =>
    report.conforms
      ? Effect.succeed(dataGraph)
      : Effect.fail(new ConformanceError({ message: ValidationReport.format(report), report })),
  );

// -----------------------------------------------------------------------------
// Service
// -----------------------------------------------------------------------------

/**
 * A validator bound to a pre-compiled shapes graph.
 *
 * @since 0.1.0
 * @category services
 */
export class Validator extends Context.Service<
  Validator,
  {
    /** The compiled shapes graph. */
    readonly shapesGraph: Shapes.ShapesGraph;
    /** Validates a data graph, producing a report. */
    readonly validate: (
      dataGraph: Dataset.Dataset,
      options?: ValidateOptions,
    ) => Effect.Effect<ValidationReport.ValidationReport, ValidationError>;
    /** Whether a data graph conforms. */
    readonly conforms: (
      dataGraph: Dataset.Dataset,
      options?: ValidateOptions,
    ) => Effect.Effect<boolean, ValidationError>;
    /** Succeeds with the data graph if it conforms, failing with a `ConformanceError` otherwise. */
    readonly check: (
      dataGraph: Dataset.Dataset,
      options?: ValidateOptions,
    ) => Effect.Effect<Dataset.Dataset, ValidationError | ConformanceError>;
  }
>()('@thomasfosterau/effect-rdf/shacl/Validator') {}

/**
 * Compiles a shapes graph into a `Validator` service implementation. The
 * given options are defaults that individual calls may override.
 *
 * @since 0.1.0
 * @category constructors
 */
export const make: (
  shapesGraph: Dataset.Dataset | Shapes.ShapesGraph,
  defaults?: ValidateOptions,
) => Effect.Effect<Validator['Service'], Shapes.ShapesGraphError> = Effect.fnUntraced(function* (
  shapesGraph,
  defaults = {},
) {
  const compiled = yield* resolveShapes(shapesGraph);

  const merge = (options?: ValidateOptions) => ({ ...defaults, ...options });
  return Validator.of({
    shapesGraph: compiled,
    validate: (data, options) => validate(data, compiled, merge(options)),
    conforms: (data, options) => conforms(data, compiled, merge(options)),
    check: (data, options) => assertConforms(data, compiled, merge(options)),
  });
});

/**
 * A layer providing a `Validator` for the given shapes graph.
 *
 * @since 0.1.0
 * @category layers
 */
export const layer = (
  shapesGraph: Dataset.Dataset | Shapes.ShapesGraph,
  defaults?: ValidateOptions,
): Layer.Layer<Validator, Shapes.ShapesGraphError> =>
  Layer.effect(Validator, make(shapesGraph, defaults));

// -----------------------------------------------------------------------------
// Schema integration
// -----------------------------------------------------------------------------

/**
 * Options for `schema`: validation options plus the severity that fails
 * decoding.
 *
 * @since 0.1.0
 * @category schemas
 */
export interface SchemaOptions extends ValidateOptions {
  /**
   * The least severe result that fails decoding: `"violation"` (default)
   * accepts data whose results are only `sh:Warning` or `sh:Info`,
   * `"warning"` also fails on warnings, and `"info"` on any result (the
   * report's own `conforms`, which is false whenever there is any result).
   * Results with a custom severity count as violations.
   */
  readonly failOn?: 'violation' | 'warning' | 'info';
}

const severityRank = (severity: Term.NamedNode): number =>
  severity.value === sh.Info.value ? 0 : severity.value === sh.Warning.value ? 1 : 2;

const thresholdRank = { info: 0, warning: 1, violation: 2 } as const;

/**
 * A `Schema` that accepts a `Dataset` only if it conforms to the given shapes
 * graph. Decoding fails with a `SchemaIssue.Composite` holding one
 * `InvalidValue` issue per failing result: its `message` annotation is the
 * formatted result (`ValidationReport.formatResult`) and its `result`
 * annotation the `ValidationResult` itself, for consumers that inspect
 * failures (focus node, path, constraint component, severity, messages). By
 * default only `sh:Violation` results fail (see `SchemaOptions.failOn`).
 * Encoding is the identity.
 *
 * Compose it with a syntax codec to parse and validate in one decode:
 * `Turtle.codec.schema.pipe(Schema.decodeTo(Validator.schema(shapes)))`.
 *
 * @since 0.1.0
 * @category schemas
 */
export const schema = (
  shapesGraph: Shapes.ShapesGraph,
  options?: SchemaOptions,
): Schema.decodeTo<Schema.declare<Dataset.Dataset>, Schema.declare<Dataset.Dataset>> => {
  const threshold = thresholdRank[options?.failOn ?? 'violation'];
  return Dataset.DatasetSchema.pipe(
    Schema.decodeTo(
      Dataset.DatasetSchema,
      SchemaTransformation.transformEffect({
        decode: (data: Dataset.Dataset, parseOptions) =>
          validate(data, shapesGraph, options).pipe(
            Effect.mapError(
              (validationError) =>
                new SchemaIssue.InvalidValue(
                  { message: validationError.message },
                  data,
                  parseOptions,
                ),
            ),
            Effect.flatMap((report) =>
              Array.match(
                Array.filter(
                  report.results,
                  (result) => severityRank(result.severity) >= threshold,
                ),
                {
                  onEmpty: () => Effect.succeed(data),
                  onNonEmpty: (failing) =>
                    Effect.fail(
                      new SchemaIssue.Composite(
                        Dataset.DatasetSchema.ast,
                        Array.map(
                          failing,
                          (validationResult) =>
                            new SchemaIssue.InvalidValue(
                              {
                                message: ValidationReport.formatResult(validationResult),
                                result: validationResult,
                              },
                              validationResult,
                              parseOptions,
                            ),
                        ),
                        data,
                      ),
                    ),
                },
              ),
            ),
          ),
        encode: (data: Dataset.Dataset) => Effect.succeed(data),
      }),
    ),
  );
};

/**
 * The SHACL `sh:Violation`, `sh:Warning` and `sh:Info` severities.
 *
 * @since 0.1.0
 * @category constants
 */
export const severities = {
  Violation: sh.Violation,
  Warning: sh.Warning,
  Info: sh.Info,
} as const;

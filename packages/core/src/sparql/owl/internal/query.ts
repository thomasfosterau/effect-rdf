/**
 * Reads a basic graph pattern as conditions on an ontology. Its variables are
 * put in the place of names, so that what it says in RDF about classes and
 * properties can be read as axioms, by the mapping that reads ontologies.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Dataset from '../../../Dataset.ts';
import { Axiom, type EntityKind } from '../../../owl/Axiom.ts';
import type { Individual } from '../../../owl/ClassExpression.ts';
import { mapAxiom, type Visitor } from '../../../owl/internal/entities.ts';
import { type KindsOf, read } from '../../../owl/internal/reader.ts';
import * as Term from '../../../Term.ts';
import { owl, rdf, rdfs, xsd } from '../../../Vocab.ts';
import * as Ast from '../../Ast.ts';
import type { Position } from './names.ts';

/**
 * What a solution has to meet.
 *
 * @internal
 */
export type Condition =
  /** The axiom is entailed. */
  | { readonly _tag: 'Entailed'; readonly axiom: Axiom }
  /** The ontology uses a name as an entity of this kind. */
  | { readonly _tag: 'Declared'; readonly kind: EntityKind; readonly pattern: Ast.TriplePattern }
  /** A triple of which the predicate is a variable, or a property of no kind or several. */
  | { readonly _tag: 'Triple'; readonly pattern: Ast.TriplePattern }
  /** The graph states a triple. */
  | { readonly _tag: 'Stated'; readonly pattern: Ast.TriplePattern };

// -----------------------------------------------------------------------------
// Variables as names
// -----------------------------------------------------------------------------

/** No IRI or datatype can be written like this, so these can't be confused with the query's own. */
const VARIABLE = '?';
const variableDatatype = Term.namedNode(VARIABLE);

/**
 * The variable that a term stands for, if any. The query's blank nodes are
 * variables too, with names that start with `@`.
 *
 * @internal
 */
export const variableOf = (term: Term.Term): Option.Option<string> => {
  if (Term.isNamedNode(term))
    return term.value.startsWith(VARIABLE) ? Option.some(term.value.slice(1)) : Option.none();
  if (Term.isLiteral(term))
    return term.datatype.value === VARIABLE ? Option.some(term.value) : Option.none();
  return Term.isBlankNode(term) && isBlank(term.value) ? Option.some(term.value) : Option.none();
};

const isBlank = (name: string): boolean => name.startsWith('@');

/** The term in a pattern, with a name in the place of a variable. */
const resource = (term: Ast.TermPattern | Term.Term): Option.Option<Individual> => {
  if (Term.isVariable(term))
    return Option.some(
      isBlank(term.value) ? Term.blankNode(term.value) : Term.namedNode(`${VARIABLE}${term.value}`),
    );
  return Term.isNamedNode(term) || Term.isBlankNode(term) ? Option.some(term) : Option.none();
};

const literal = (term: Ast.TermPattern | Term.Term): Option.Option<Term.Literal> => {
  if (Term.isVariable(term)) return Option.some(Term.literal(term.value, variableDatatype));
  return Term.isLiteral(term) ? Option.some(term) : Option.none();
};

/**
 * The variables of an axiom, with each position that they are in.
 *
 * @internal
 */
export const variablesOf = (
  axiom: Axiom,
): ReadonlyArray<readonly [name: string, position: Position]> => {
  const found: Array<readonly [string, Position]> = [];
  const note =
    (position: Position) =>
    <A extends Term.Term>(term: A): A => {
      const name = variableOf(term);
      if (Option.isSome(name)) found.push([name.value, position]);
      return term;
    };
  mapAxiom(axiom, {
    Class: note('Class'),
    ObjectProperty: note('ObjectProperty'),
    DataProperty: note('DataProperty'),
    Datatype: note('Datatype'),
    Individual: note('Individual'),
    Literal: note('Literal'),
  } satisfies Visitor);
  return found;
};

const patternVariables = (pattern: Ast.TriplePattern): ReadonlyArray<string> => {
  const names = (term: Ast.TermPattern | Term.Term): ReadonlyArray<string> => {
    if (Term.isVariable(term)) return [term.value];
    return Term.isTriple(term) ? [term.subject, term.predicate, term.object].flatMap(names) : [];
  };
  return [pattern.subject, pattern.predicate, pattern.object].flatMap(names);
};

/**
 * @internal
 */
export const variablesOfCondition = (condition: Condition): ReadonlyArray<string> => {
  if (Predicate.isTagged(condition, 'Entailed'))
    return variablesOf(condition.axiom).map(([name]) => name);
  return patternVariables(condition.pattern);
};

// -----------------------------------------------------------------------------
// Triples
// -----------------------------------------------------------------------------

const declarations: ReadonlyMap<string, EntityKind> = new Map<string, EntityKind>([
  [owl.Class.value, 'Class'],
  [rdfs.Class.value, 'Class'],
  [owl.ObjectProperty.value, 'ObjectProperty'],
  [owl.DatatypeProperty.value, 'DataProperty'],
  [owl.AnnotationProperty.value, 'AnnotationProperty'],
  [rdfs.Datatype.value, 'Datatype'],
  [owl.NamedIndividual.value, 'NamedIndividual'],
]);

/** Classes that say nothing about their instances under the direct semantics. */
const statedTypes: ReadonlySet<string> = new Set(
  [
    owl.Ontology,
    owl.OntologyProperty,
    owl.DeprecatedClass,
    owl.DeprecatedProperty,
    owl.Axiom,
    owl.Annotation,
    rdf.Property,
    rdf.Statement,
  ].map((iri) => iri.value),
);

const statedPredicates: ReadonlySet<string> = new Set(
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
    owl.annotatedProperty,
    owl.annotatedSource,
    owl.annotatedTarget,
  ].map((iri) => iri.value),
);

const isReserved = (iri: string): boolean =>
  iri.startsWith(owl.base) || iri.startsWith(rdfs.base) || iri.startsWith(rdf.base);

const propertyAssertion = (
  pattern: Ast.TriplePattern,
  property: Term.NamedNode,
  kind: EntityKind,
): Option.Option<Axiom> =>
  Option.flatMap(resource(pattern.subject), (subject): Option.Option<Axiom> =>
    kind === 'DataProperty'
      ? Option.map(literal(pattern.object), (value) =>
          Axiom.DataPropertyAssertion({ negative: false, property, subject, value }),
        )
      : Option.map(resource(pattern.object), (object) =>
          Axiom.ObjectPropertyAssertion({
            negative: false,
            property: { iri: property, inverse: false },
            subject,
            object,
          }),
        ),
  );

/**
 * The assertions that a triple makes if its predicate is this name, or this
 * variable for a property of the kind.
 *
 * @internal
 */
export const assertion = (pattern: Ast.TriplePattern, kind: EntityKind): Option.Option<Axiom> =>
  Option.flatMap(resource(pattern.predicate), (predicate) => {
    if (!Term.isNamedNode(predicate)) return Option.none();
    if (kind !== 'Class') return propertyAssertion(pattern, predicate, kind);
    return Option.all([resource(pattern.subject), resource(pattern.object)]).pipe(
      Option.flatMap(([individual, iri]) =>
        Term.isNamedNode(iri)
          ? Option.some(Axiom.ClassAssertion({ type: { _tag: 'Class', iri }, individual }))
          : Option.none(),
      ),
    );
  });

/** What a pattern's triples are, before those about classes and properties are read. */
interface Sorted {
  readonly conditions: ReadonlyArray<Condition>;
  /** The triples to read as axioms, and the pattern each comes from. */
  readonly syntax: ReadonlyArray<readonly [Term.Quad, Ast.TriplePattern]>;
  /** The properties named in the triples to read whose kind the ontology does not tell. */
  readonly unclear: ReadonlyArray<string>;
}

const PROPERTY_KINDS = ['ObjectProperty', 'DataProperty'] as const;

const sort = (patterns: ReadonlyArray<Ast.TriplePattern>, kindsOf: KindsOf): Sorted => {
  const conditions: Array<Condition> = [];
  const syntax: Array<readonly [Term.Quad, Ast.TriplePattern]> = [];
  const declared = new Map<string, EntityKind>();
  const unclear = new Set<string>();
  /** Reads a pattern with a property the ontology has the kind of. */
  const sortAssertion = (
    pattern: Ast.TriplePattern,
    [kind, ...others]: ReadonlyArray<(typeof PROPERTY_KINDS)[number]>,
  ): void => {
    const axiom =
      kind === undefined || Array.isReadonlyArrayNonEmpty(others)
        ? Option.none()
        : assertion(pattern, kind);
    conditions.push(
      Option.match(axiom, {
        onNone: (): Condition => ({ _tag: 'Triple', pattern }),
        onSome: (stated) => ({ _tag: 'Entailed', axiom: stated }),
      }),
    );
  };
  /** Reads a pattern that says what kind of thing something is. */
  const sortDeclaration = (pattern: Ast.TriplePattern, kind: EntityKind): void => {
    const isBlankSubject = Term.isVariable(pattern.subject) && isBlank(pattern.subject.value);
    if (!isBlankSubject) conditions.push({ _tag: 'Declared', kind, pattern });
    Option.map(Option.flatMap(resource(pattern.subject), variableOf), (name) =>
      declared.set(name, kind),
    );
  };
  const sortSyntax = (pattern: Ast.TriplePattern, predicate: Term.NamedNode): void => {
    const { object } = pattern;
    const subject = resource(pattern.subject);
    const value = Option.orElse(resource(object), () => literal(object));
    if (Option.isSome(subject) && Option.isSome(value))
      syntax.push([Term.quad(subject.value, predicate, value.value), pattern]);
    else conditions.push({ _tag: 'Stated', pattern });
  };
  const sortOne = (pattern: Ast.TriplePattern): void => {
    const { predicate, object } = pattern;
    if (Term.isVariable(predicate)) {
      conditions.push({ _tag: 'Triple', pattern });
      return;
    }
    const kinds = kindsOf(predicate.value);
    const own = PROPERTY_KINDS.filter((kind) => kinds.has(kind));
    if (Array.isReadonlyArrayNonEmpty(own)) {
      sortAssertion(pattern, own);
      return;
    }
    const type = predicate.value === rdf.type.value && Term.isNamedNode(object) ? object.value : '';
    if (
      !isReserved(predicate.value) ||
      statedPredicates.has(predicate.value) ||
      statedTypes.has(type)
    ) {
      conditions.push({ _tag: 'Stated', pattern });
      return;
    }
    Option.map(Option.fromNullishOr(declarations.get(type)), (kind) =>
      sortDeclaration(pattern, kind),
    );
    sortSyntax(pattern, predicate);
  };
  patterns.forEach(sortOne);
  const noteProperty = (term: Term.Term): void => {
    if (!Term.isNamedNode(term)) return;
    const kinds = kindsOf(term.value);
    if ([...PROPERTY_KINDS, 'AnnotationProperty' as const].some((kind) => kinds.has(kind))) return;
    if (!declared.has(term.value.slice(1))) unclear.add(term.value);
  };
  syntax.forEach(([{ subject, predicate, object }]) => {
    if (propertyPairs.has(predicate.value)) {
      noteProperty(subject);
      noteProperty(object);
    } else if (propertySubjects.has(predicate.value)) noteProperty(subject);
    else if (propertyObjects.has(predicate.value)) noteProperty(object);
    else if (Term.isNamedNode(object) && object.value === owl.FunctionalProperty.value)
      noteProperty(subject);
  });
  return { conditions, syntax, unclear: [...unclear] };
};

const iris = (terms: ReadonlyArray<Term.NamedNode>): ReadonlySet<string> =>
  new Set(terms.map((term) => term.value));

const propertyPairs = iris([rdfs.subPropertyOf, owl.equivalentProperty, owl.propertyDisjointWith]);
const propertySubjects = iris([rdfs.domain, rdfs.range]);
const propertyObjects = iris([owl.onProperty, owl.assertionProperty]);

// -----------------------------------------------------------------------------
// Axioms
// -----------------------------------------------------------------------------

/** Whether a class is put where a data range belongs, or the other way round. */
const confusesRanges = (axiom: Axiom, kindsOf: KindsOf): boolean => {
  let confused = false;
  const visitor: Visitor = {
    Class: (iri) => {
      const isDatatype = iri.value.startsWith(xsd.base) || kindsOf(iri.value).has('Datatype');
      confused ||= isDatatype && !kindsOf(iri.value).has('Class');
      return iri;
    },
    ObjectProperty: (iri) => iri,
    DataProperty: (iri) => iri,
    Datatype: (iri) => iri,
    Individual: (individual) => individual,
    Literal: (value) => value,
  };
  mapAxiom(axiom, visitor);
  return confused;
};

/** The conditions of the triples to read, if the unclear properties have these kinds. */
const readAxioms = (
  { syntax }: Sorted,
  kindsOf: KindsOf,
  chosen: ReadonlyMap<string, EntityKind>,
): Option.Option<ReadonlyArray<Condition>> => {
  const patternOf = new Map(syntax.map(([quad, pattern]) => [quad.key, pattern]));
  const kinds: KindsOf = (iri) => {
    const kind = chosen.get(iri);
    return kind === undefined ? kindsOf(iri) : new Set([kind]);
  };
  const reading = read(
    Dataset.fromIterable(patternOf.size === 0 ? [] : syntax.map(([quad]) => quad)),
    kinds,
  );
  const axioms = reading.axioms.filter((axiom) => !Predicate.isTagged(axiom, 'Declaration'));
  if (
    Array.isReadonlyArrayNonEmpty(reading.problems) ||
    axioms.some((axiom) => confusesRanges(axiom, kindsOf))
  )
    return Option.none();
  return Option.some([
    ...axioms.map((axiom): Condition => ({ _tag: 'Entailed', axiom })),
    ...reading.ignored.flatMap((quad): ReadonlyArray<Condition> => {
      const pattern = patternOf.get(quad.key);
      return pattern === undefined ? [] : [{ _tag: 'Stated', pattern }];
    }),
  ]);
};

/** Each way of giving the unclear properties a kind. */
const assignments = (
  unclear: ReadonlyArray<string>,
): ReadonlyArray<ReadonlyMap<string, EntityKind>> =>
  unclear.reduce<ReadonlyArray<ReadonlyMap<string, EntityKind>>>(
    (partial, iri) =>
      partial.flatMap((kinds) => PROPERTY_KINDS.map((kind) => new Map([...kinds, [iri, kind]]))),
    [new Map()],
  );

/** A pattern with more properties of unknown kind than this is taken to be about objects only. */
const MAX_UNCLEAR = 6;

/**
 * Each way of reading the pattern, as conditions to meet together. The
 * solutions are those of any of them.
 *
 * @internal
 */
export const conditionsOf = (
  patterns: ReadonlyArray<Ast.TriplePattern>,
  kindsOf: KindsOf,
): ReadonlyArray<ReadonlyArray<Condition>> => {
  const sorted = sort(patterns, kindsOf);
  const complete = (conditions: ReadonlyArray<Condition>): ReadonlyArray<Condition> => [
    ...sorted.conditions,
    ...conditions,
  ];
  if (Array.isReadonlyArrayEmpty(sorted.syntax)) return [complete([])];
  const wanted = sorted.syntax
    .flatMap(([, pattern]) => patternVariables(pattern))
    .filter((name) => !isBlank(name));
  const readings = assignments(sorted.unclear.length > MAX_UNCLEAR ? [] : sorted.unclear)
    .flatMap((chosen) => Option.toArray(readAxioms(sorted, kindsOf, chosen)))
    .filter((conditions) => {
      // An expression that no axiom uses says nothing, so it must be the graph that is asked about.
      const found = new Set(
        [...sorted.conditions, ...conditions].flatMap((condition) =>
          variablesOfCondition(condition),
        ),
      );
      return (
        wanted.every((name) => found.has(name)) &&
        Array.isReadonlyArrayNonEmpty([...sorted.conditions, ...conditions])
      );
    });
  return Array.isReadonlyArrayEmpty(readings)
    ? [complete(sorted.syntax.map(([, pattern]): Condition => ({ _tag: 'Stated', pattern })))]
    : readings.map(complete);
};

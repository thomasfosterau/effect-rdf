/**
 * RDF entailment: whether one graph follows from another, and whether a graph
 * contradicts itself, under the simple, RDF and RDFS regimes of RDF 1.2
 * Semantics with recognised datatypes (D-entailment).
 *
 * @since 0.9.0
 */
import * as Array from 'effect/Array';
import * as HashMap from 'effect/HashMap';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Dataset from './Dataset.ts';
import * as Datatypes from './internal/datatypes.ts';
import * as Rdfs from './Rdfs.ts';
import * as Term from './Term.ts';
import { rdf, rdfs, xsd } from './Vocab.ts';

/**
 * An entailment regime, each entailing everything the one before it does.
 *
 * @since 0.9.0
 * @category models
 */
export type Regime = 'Simple' | 'RDF' | 'RDFS';

/**
 * @since 0.9.0
 * @category models
 */
export interface Options {
  /** Defaults to `RDFS`. */
  readonly regime?: Regime;
  /**
   * The datatypes whose literals stand for their values, so that
   * `"010"^^xsd:integer` and `"10.0"^^xsd:decimal` are the same thing. Defaults
   * to all of `datatypes`. Any other datatype is not recognised: its literals
   * equal only themselves and are never ill-typed. `xsd:string`,
   * `rdf:langString` and `rdf:dirLangString` are always recognised.
   */
  readonly datatypes?: Iterable<Term.NamedNode>;
}

/**
 * The datatypes that can be recognised: the XSD datatypes RDF uses, `rdf:JSON`,
 * `rdf:langString` and `rdf:dirLangString`. `rdf:XMLLiteral` and `rdf:HTML`
 * can't be.
 *
 * @since 0.9.0
 * @category datatypes
 */
export const datatypes: ReadonlyArray<Term.NamedNode> = Datatypes.supported;

/**
 * A reason no interpretation can make a graph true: a literal of a recognised
 * datatype whose lexical form has no value, or a term that would have to be in
 * the value spaces of `datatypes`, which have no such value in common. If a
 * datatype is declared a subclass of one it isn't contained in, the term is an
 * example value.
 *
 * @since 0.9.0
 * @category models
 */
export type Inconsistency =
  | { readonly _tag: 'IllTypedLiteral'; readonly literal: Term.Literal }
  | {
      readonly _tag: 'DatatypeClash';
      readonly term: Term.Object;
      readonly datatypes: ReadonlyArray<Term.NamedNode>;
    };

const ALWAYS = [xsd.string, rdf.langString, rdf.dirLangString];

/** The recognised datatypes, by IRI. */
type Recognized = MutableHashMap.MutableHashMap<string, Term.NamedNode>;

const recognizedBy = (options: Options): Recognized => {
  const supported = MutableHashSet.fromIterable(datatypes.map((datatype) => datatype.value));
  return MutableHashMap.fromIterable(
    [...ALWAYS, ...(options.datatypes ?? datatypes)]
      .filter((datatype) => MutableHashSet.has(supported, datatype.value))
      .map((datatype) => [datatype.value, datatype] as const),
  );
};

/** What a stand-in stands for: a term of the graph, and its value if it has a recognised one. */
interface Meaning {
  readonly term: Term.BlankNode | Term.Literal;
  readonly value: Option.Option<Datatypes.Value>;
}

/** The meaning of each stand-in, by its IRI. */
type Meanings = MutableHashMap.MutableHashMap<string, Meaning>;

/**
 * The rules need literals as subjects and blank nodes as predicates, which RDF
 * has not. So literals and the premise's blank nodes are replaced by IRIs that
 * stand for them, the same one for literals with the same value. No real IRI
 * starts with `_:` or `"`.
 */
const standIn = (
  term: Term.BlankNode | Term.Literal,
  recognized: Recognized,
  meanings: Meanings,
): Term.NamedNode => {
  const value =
    Term.isLiteral(term) && MutableHashMap.has(recognized, term.datatype.value)
      ? Datatypes.valueOf(term)
      : Option.none();
  const iri = Option.match(value, {
    onNone: () => term.key,
    onSome: ({ space, text }) => `"" ${space} ${text}`,
  });
  if (!MutableHashMap.has(meanings, iri)) MutableHashMap.set(meanings, iri, { term, value });
  return Term.namedNode(iri);
};

/** Every term of the default graph, those inside triple terms included. */
const termsOf = (self: Dataset.Dataset): ReadonlyArray<Term.Object> => {
  const seen = MutableHashMap.empty<string, Term.Object>();
  const stack: Array<Term.Object> = Array.flatMap(Dataset.toArray(self), (quad) => [
    quad.subject,
    quad.predicate,
    quad.object,
  ]);
  for (;;) {
    const term = stack.pop();
    if (term === undefined) break;
    if (MutableHashMap.has(seen, term.key)) continue;
    MutableHashMap.set(seen, term.key, term);
    if (Term.isTriple(term)) stack.push(term.subject, term.predicate, term.object);
  }
  return Array.fromIterable(MutableHashMap.values(seen));
};

/** The terms that would have to be values of datatypes they can't be values of. */
const clashesOf = (
  facts: Dataset.Dataset,
  meanings: Meanings,
  recognized: Recognized,
): ReadonlyArray<Inconsistency> => {
  const typed = MutableHashMap.empty<
    string,
    { readonly subject: Term.Subject; readonly types: Array<Term.NamedNode> }
  >();
  datatypes
    .filter((datatype) => MutableHashMap.has(recognized, datatype.value))
    .forEach((datatype) => {
      Dataset.subjectsOf(facts, rdf.type, datatype).forEach((subject) => {
        const entry = MutableHashMap.get(typed, subject.key);
        if (Option.isSome(entry)) entry.value.types.push(datatype);
        else MutableHashMap.set(typed, subject.key, { subject, types: [datatype] });
      });
    });
  return Array.flatMap(Array.fromIterable(MutableHashMap.values(typed)), ({ subject, types }) => {
    const meaning = Term.isNamedNode(subject)
      ? MutableHashMap.get(meanings, subject.value)
      : Option.none<Meaning>();
    const term = Option.match(meaning, {
      onNone: (): Term.Object => subject,
      onSome: (item) => item.term,
    });
    const value = Option.flatMap(meaning, (item) => item.value);
    const pairs: ReadonlyArray<readonly [Term.NamedNode, Term.NamedNode]> =
      Term.isLiteral(term) && Option.isSome(value)
        ? types
            .filter((datatype) => !Datatypes.contains(datatype.value, value.value))
            .map((datatype) => [term.datatype, datatype])
        : Array.flatMap(types, (left, index) =>
            types
              .slice(index + 1)
              .filter((right) => Datatypes.disjoint(left.value, right.value))
              .map((right) => [left, right] as const),
          );
    return pairs.map((clash): Inconsistency => ({ _tag: 'DatatypeClash', term, datatypes: clash }));
  });
};

/** The premise and everything the rules derive from it, over stand-ins. */
interface Model {
  readonly facts: Dataset.Dataset;
  readonly meanings: Meanings;
  readonly recognized: Recognized;
  readonly inconsistencies: ReadonlyArray<Inconsistency>;
}

/**
 * Derives what follows from the premise about its own terms and those of the
 * conclusion: some axioms hold of every term, so only the ones that could
 * matter are stated.
 */
const makeModel = (
  premise: Dataset.Dataset,
  conclusion: Dataset.Dataset,
  options: Options,
): Model => {
  const regime = options.regime ?? 'RDFS';
  const recognized = recognizedBy(options);
  const meanings: Meanings = MutableHashMap.empty();
  const premiseTerms = termsOf(premise);
  const illTyped = Array.filter(premiseTerms, Term.isLiteral)
    .filter(
      (literal) =>
        MutableHashMap.has(recognized, literal.datatype.value) &&
        Option.isNone(Datatypes.valueOf(literal)),
    )
    .map((literal): Inconsistency => ({ _tag: 'IllTypedLiteral', literal }));
  const asserted = Dataset.map(premise, (quad) =>
    Term.mapTerms(quad, (term) =>
      Term.isBlankNode(term) || Term.isLiteral(term) ? standIn(term, recognized, meanings) : term,
    ),
  );
  if (regime === 'Simple')
    return { facts: asserted, meanings, recognized, inconsistencies: illTyped };

  const conclusionTerms = termsOf(conclusion);
  const terms = [...premiseTerms, ...conclusionTerms];
  const mentioned = MutableHashMap.fromIterable(
    [
      ...ALWAYS,
      ...terms
        .map((term) => (Term.isLiteral(term) ? term.datatype : term))
        .filter(Term.isNamedNode),
    ]
      .filter((term) => MutableHashMap.has(recognized, term.value))
      .map((term) => [term.value, term] as const),
  );
  const known = Array.fromIterable(MutableHashMap.values(mentioned));
  const facts = Dataset.mutate(asserted, (builder) => {
    const type = (subject: Term.Subject, cls: Term.NamedNode) =>
      builder.add(Term.quad(subject, rdf.type, cls));
    // The values, with one or more of each datatype: a value space is never empty (rdfD1, rdfD1a).
    [
      ...Array.filter(terms, Term.isLiteral),
      ...known.flatMap((datatype) => Datatypes.witnesses(datatype.value)),
    ].forEach((literal) => {
      const subject = standIn(literal, recognized, meanings);
      const value = Option.flatMap(
        MutableHashMap.get(meanings, subject.value),
        (meaning) => meaning.value,
      );
      if (Option.isSome(value))
        known
          .filter((datatype) => Datatypes.contains(datatype.value, value.value))
          .forEach((datatype) => type(subject, datatype));
    });
    // Whatever is used as a predicate is a property (rdfD2), in a triple term too.
    Dataset.predicates(premise).forEach((predicate) => type(predicate, rdf.Property));
    termsOf(asserted)
      .filter(Term.isTriple)
      .forEach((term) => {
        type(term.predicate, rdf.Property);
        if (regime === 'RDFS') type(term, rdfs.Proposition);
      });
    terms.filter(Rdfs.isMembershipProperty).forEach((term) => type(term, rdf.Property));
    if (regime === 'RDFS') {
      terms.filter(Term.isNamedNode).forEach((term) => type(term, rdfs.Resource));
      known.forEach((datatype) => type(datatype, rdfs.Datatype));
      // Some proposition exists (rdfs14a).
      type(Term.triple(rdf.nil, rdf.type, rdf.List), rdfs.Proposition);
    } else Rdfs.rdfAxioms().forEach((quad) => builder.add(quad));
  });
  const closed = regime === 'RDFS' ? Rdfs.closure(facts, { full: true }) : facts;
  return {
    facts: closed,
    meanings,
    recognized,
    inconsistencies: [...illTyped, ...clashesOf(closed, meanings, recognized)],
  };
};

/** What each blank node of a pattern stands for, by its key. */
type Bindings = HashMap.HashMap<string, Term.Term>;

/** The term with its bound blank nodes filled in, if that leaves none unbound. */
const resolve = (term: Term.Object, bindings: Bindings): Option.Option<Term.Term> => {
  if (Term.isBlankNode(term)) return HashMap.get(bindings, term.key);
  if (!Term.isTriple(term) || !Term.hasBlankNodes(term)) return Option.some(term);
  const filled = Term.mapTerms(term, (part) =>
    Option.getOrElse(HashMap.get(bindings, part.key), () => part),
  );
  return Term.hasBlankNodes(filled) ? Option.none() : Option.some(filled);
};

/** Matches a pattern term with a fact's, binding the blank nodes not yet bound. */
const bind = (
  pattern: Term.Term,
  target: Term.Term,
  bindings: Bindings,
): Option.Option<Bindings> => {
  if (Term.isBlankNode(pattern))
    return Option.match(HashMap.get(bindings, pattern.key), {
      onNone: () => Option.some(HashMap.set(bindings, pattern.key, target)),
      onSome: (bound) => (bound.key === target.key ? Option.some(bindings) : Option.none()),
    });
  if (Term.isTriple(pattern) && Term.isTriple(target))
    return pattern.predicate.key === target.predicate.key
      ? Option.flatMap(bind(pattern.subject, target.subject, bindings), (next) =>
          bind(pattern.object, target.object, next),
        )
      : Option.none();
  return pattern.key === target.key ? Option.some(bindings) : Option.none();
};

const patternOf = (quad: Term.Quad, bindings: Bindings): Dataset.Pattern => ({
  predicate: quad.predicate,
  ...Option.match(Option.filter(resolve(quad.subject, bindings), Term.isSubject), {
    onNone: () => ({}),
    onSome: (subject) => ({ subject }),
  }),
  ...Option.match(Option.filter(resolve(quad.object, bindings), Term.isObject), {
    onNone: () => ({}),
    onSome: (object) => ({ object }),
  }),
});

/** The keys of the blank nodes in a quad, those in a triple term included. */
const blankKeys = (quad: Term.Quad): ReadonlyArray<string> =>
  termsOf(Dataset.make(quad))
    .filter(Term.isBlankNode)
    .map((term) => term.key);

/** Splits quads into groups that share no blank node, which can be matched independently. */
const components = (quads: ReadonlyArray<Term.Quad>): ReadonlyArray<ReadonlyArray<Term.Quad>> => {
  const parents = MutableHashMap.empty<string, string>();
  const find = (key: string): string => {
    let root = key;
    for (;;) {
      const parent = Option.getOrElse(MutableHashMap.get(parents, root), () => root);
      if (parent === root) break;
      // Halve the path, so that long chains stay cheap.
      const next = Option.getOrElse(MutableHashMap.get(parents, parent), () => parent);
      MutableHashMap.set(parents, root, next);
      root = next;
    }
    return root;
  };
  const roots = quads.map((quad) => {
    const keys = blankKeys(quad);
    const [first = ''] = keys;
    keys.forEach((key) => MutableHashMap.set(parents, find(key), find(first)));
    return [first, quad] as const;
  });
  const groups = MutableHashMap.empty<string, Array<Term.Quad>>();
  roots.forEach(([key, quad]) => {
    const group = MutableHashMap.get(groups, find(key));
    if (Option.isSome(group)) group.value.push(quad);
    else MutableHashMap.set(groups, find(key), [quad]);
  });
  return Array.fromIterable(MutableHashMap.values(groups));
};

/** The count of a quad that has been matched. */
const MATCHED = Infinity;

/** A step of the search: the counts before `matched` was, and the bindings that matching it gave. */
interface Step {
  readonly counts: ReadonlyArray<number>;
  readonly matched: number;
  readonly bindings: Bindings;
}

/** Whether some assignment of the quads' blank nodes makes every one of them a fact. */
const matches = (facts: Dataset.Dataset, quads: ReadonlyArray<Term.Quad>): boolean => {
  const keys = quads.map(blankKeys);
  const users = MutableHashMap.empty<string, Array<number>>();
  keys.forEach((own, index) =>
    own.forEach((key) => {
      const known = MutableHashMap.get(users, key);
      if (Option.isSome(known)) known.value.push(index);
      else MutableHashMap.set(users, key, [index]);
    }),
  );
  const countOf = (quad: Term.Quad, bindings: Bindings): number =>
    Dataset.count(facts, patternOf(quad, bindings));
  /** The counts after a step: only those of quads that share a blank node with it change. */
  const countsAfter = ({ counts, matched, bindings }: Step): ReadonlyArray<number> => {
    const next = Array.copy(counts);
    next[matched] = MATCHED;
    (keys[matched] ?? []).forEach((key) =>
      Option.getOrElse(MutableHashMap.get(users, key), (): Array<number> => []).forEach((index) => {
        const quad = quads[index];
        if (quad !== undefined && next[index] !== MATCHED) next[index] = countOf(quad, bindings);
      }),
    );
    return next;
  };

  // Depth-first, always matching the quad with the fewest candidate facts. The stack is explicit
  // because a conclusion can be a long list.
  const stack: Array<Step> = [
    {
      counts: quads.map((quad) => countOf(quad, HashMap.empty())),
      matched: -1,
      bindings: HashMap.empty(),
    },
  ];
  for (;;) {
    const step = stack.pop();
    if (step === undefined) return false;
    const { bindings } = step;
    const counts = step.matched < 0 ? step.counts : countsAfter(step);
    let matched = -1;
    let fewest = MATCHED;
    counts.forEach((count, index) => {
      if (count < fewest) {
        fewest = count;
        matched = index;
      }
    });
    const quad = quads[matched];
    if (quad === undefined) return true;
    if (fewest === 0) continue;
    Dataset.match(facts, patternOf(quad, bindings)).forEach((fact) => {
      const next = Option.flatMap(bind(quad.subject, fact.subject, bindings), (bound) =>
        bind(quad.object, fact.object, bound),
      );
      if (Option.isSome(next)) stack.push({ counts, matched, bindings: next.value });
    });
  }
};

/**
 * Whether the default graph of `premise` entails that of `conclusion`:
 * whatever makes the first true makes the second true. A blank node of the
 * conclusion says only that something exists, and shares nothing with one of
 * the same label in the premise. An inconsistent premise entails everything.
 *
 * Matching blank nodes takes exponential time in the worst case, so don't pass
 * a conclusion from an untrusted source.
 *
 * @example
 * ```ts
 * import { Dataset, Entailment, Term, Vocab, Xsd } from '@thomasfosterau/effect-rdf';
 *
 * const says = (value: Term.Literal) =>
 *   Dataset.make(Term.quad(Term.namedNode('urn:a'), Term.namedNode('urn:p'), value));
 *
 * Entailment.entails(says(Term.literal('010', Vocab.xsd.integer)), says(Xsd.integer(10))); // true
 * ```
 *
 * @since 0.9.0
 * @category entailment
 */
export const entails = (
  premise: Dataset.Dataset,
  conclusion: Dataset.Dataset,
  options: Options = {},
): boolean => {
  const asserted = Dataset.graph(premise, Term.defaultGraph);
  const claimed = Dataset.graph(conclusion, Term.defaultGraph);
  const {
    facts,
    meanings,
    recognized,
    inconsistencies: found,
  } = makeModel(asserted, claimed, options);
  if (Array.isReadonlyArrayNonEmpty(found)) return true;
  const claims = Dataset.toArray(claimed).map((quad) =>
    Term.mapTerms(quad, (term) =>
      Term.isLiteral(term) ? standIn(term, recognized, meanings) : term,
    ),
  );

  return (
    claims.every((quad) => Term.hasBlankNodes(quad) || Dataset.has(facts, quad)) &&
    components(claims.filter(Term.hasBlankNodes)).every((quads) => matches(facts, quads))
  );
};

/**
 * Why the default graph of a dataset can't be true, as every contradiction
 * found; none if it is consistent.
 *
 * @since 0.9.0
 * @category entailment
 */
export const inconsistencies = (
  self: Dataset.Dataset,
  options: Options = {},
): ReadonlyArray<Inconsistency> =>
  makeModel(Dataset.graph(self, Term.defaultGraph), Dataset.empty, options).inconsistencies;

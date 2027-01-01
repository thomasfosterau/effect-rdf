/**
 * Pretty-printing writer shared by the Turtle and TriG serializers.
 *
 * @internal
 */
import * as Iri from '../../Iri.ts';
import * as Isomorphism from '../../Isomorphism.ts';
import * as PrefixMap from '../../PrefixMap.ts';
import * as Term from '../../Term.ts';
import { commonPrefixes, rdf, xsd } from '../../Vocab.ts';
import * as Lexical from '../../ntriples/Lexical.ts';
import * as Array from 'effect/Array';
import * as Iterable from 'effect/Iterable';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';

/** @internal */
export class SerializeFailure extends Error {}

/** @internal */
export interface WriterOptions {
  readonly trig: boolean;
  readonly prefixes: Option.Option<PrefixMap.PrefixMap>;
  readonly baseIri: Option.Option<string>;
  readonly autoPrefixes: boolean;
  readonly sparqlDirectives: boolean;
  readonly indent: string;
}

const RDF_TYPE = rdf.type.value;
const RDF_FIRST = rdf.first.value;
const RDF_REST = rdf.rest.value;
const RDF_NIL = rdf.nil.value;
const RDF_REIFIES = rdf.reifies.value;
const XSD_INTEGER = xsd.integer.value;
const XSD_DECIMAL = xsd.decimal.value;
const XSD_DOUBLE = xsd.double.value;
const XSD_BOOLEAN = xsd.boolean.value;

const INTEGER = /^[+-]?[0-9]+$/;
const DECIMAL = /^[+-]?[0-9]*\.[0-9]+$/;
const DOUBLE =
  /^[+-]?(?:[0-9]+\.[0-9]*[eE][+-]?[0-9]+|\.[0-9]+[eE][+-]?[0-9]+|[0-9]+[eE][+-]?[0-9]+)$/;

/** Characters that may be backslash-escaped in a local name (minus URL delimiters). */
const LOCAL_ESCAPABLE = "_~.-!$&'()*+,;=@";

/** An ASCII local name that is already a `PN_LOCAL` (or empty): no character needs encoding. */
const PLAIN_LOCAL = /^(?:[A-Za-z0-9_:](?:[A-Za-z0-9_:.-]*[A-Za-z0-9_:-])?)?$/;

/**
 * The characters a long (`"""`) string escapes: `\`, `"`, controls other than
 * tab and line feed, and the noncharacters U+FFFE and U+FFFF. Written as what
 * is kept, so that it names no control character.
 */
const LONG_ESCAPED = /[\\"]|[^\t\n -~\x80-\u{fffd}\u{10000}-\u{10ffff}]/gu;

// -----------------------------------------------------------------------------
// Lexical helpers
// -----------------------------------------------------------------------------

/** The code point of a one-character string. */
const codePoint = (ch: string): number => ch.codePointAt(0) ?? 0;

/** Whether `prefix` is a valid `PN_PREFIX` (or empty). */
export const isPrefixName = (prefix: string): boolean => {
  if (prefix === '') return true;
  const chars = globalThis.Array.from(prefix, codePoint);
  return (
    Array.isReadonlyArrayNonEmpty(chars) &&
    Lexical.isPnCharsBase(Array.headNonEmpty(chars)) &&
    Array.lastNonEmpty(chars) !== 0x2e &&
    chars.every((char) => Lexical.isPnChars(char) || char === 0x2e)
  );
};

/** Encodes a local name character by character, escaping what `PN_LOCAL` needs escaped. */
const encodeLocalChars = (local: string): Option.Option<string> => {
  const chars = globalThis.Array.from(local);
  const last = chars.length - 1;
  let out = '';
  let index = 0;
  let ok = true;
  while (index <= last) {
    const ch = chars[index] ?? '';
    const codePointValue = codePoint(ch);
    const plain =
      index === 0
        ? Lexical.isPnCharsU(codePointValue) ||
          codePointValue === 0x3a ||
          Lexical.isDigit(codePointValue)
        : Lexical.isPnChars(codePointValue) ||
          codePointValue === 0x3a ||
          (codePointValue === 0x2e && index !== last);
    if (plain) {
      out += ch;
      index += 1;
      continue;
    }
    const h1 = chars[index + 1] ?? '';
    const h2 = chars[index + 2] ?? '';
    if (
      codePointValue === 0x25 &&
      index + 2 < chars.length &&
      Lexical.isHex(h1.charCodeAt(0)) &&
      Lexical.isHex(h2.charCodeAt(0))
    ) {
      out += ch + h1 + h2;
      index += 3;
      continue;
    }
    if (LOCAL_ESCAPABLE.includes(ch)) {
      out += `\\${ch}`;
      index += 1;
      continue;
    }
    ok = false;
    break;
  }
  return ok ? Option.some(out) : Option.none();
};

/** Encodes a local name as `PN_LOCAL`, or returns `None` if it cannot be. */
export const encodeLocalName = (local: string): Option.Option<string> =>
  PLAIN_LOCAL.test(local) ? Option.some(local) : encodeLocalChars(local);

const hex4 = (code: number): string => `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`;

const escapeLong = (ch: string): string =>
  ch === '\\' ? '\\\\' : ch === '"' ? '\\"' : ch === '\r' ? '\\r' : hex4(ch.charCodeAt(0));

/** Formats a string as a Turtle string literal, using `"""` for multi-line text. */
export const quoteString = (value: string): string =>
  value.includes('\n')
    ? `"""${value.replace(LONG_ESCAPED, escapeLong)}"""`
    : `"${Term.escapeString(value)}"`;

// -----------------------------------------------------------------------------
// Analysis
// -----------------------------------------------------------------------------

interface BlankInfo {
  readonly objectRefs: Array<Term.Quad>;
  inTripleTerm: boolean;
  asGraph: boolean;
  /** The graph the node is first a subject in, and whether it is a subject in any other. */
  subjectGraph?: string;
  manyGraphs: boolean;
}

/** Calls `f` for every blank node in `t`, looking inside triple terms. */
const visitBlankNodes = (term: Term.Term, transform: (b: Term.BlankNode) => void): void => {
  if (Term.isBlankNode(term)) {
    transform(term);
  } else if (Term.isTriple(term)) {
    visitBlankNodes(term.subject, transform);
    visitBlankNodes(term.object, transform);
  }
};

/** Throws when a triple term's subject is itself a triple term, at any depth of objects. */
const checkTriple = (triple: Term.Triple): void => {
  if (Term.isTriple(triple.subject)) {
    throw new SerializeFailure(
      `Triple terms cannot be the subject of a triple term in Turtle 1.2: ${triple.key}`,
    );
  }
  if (Term.isTriple(triple.object)) checkTriple(triple.object);
};

/** Whether a quad is made of the terms every syntax allows, as nearly all are. */
const isPlainQuad = ({ subject, predicate, object, graph }: Term.Quad): boolean =>
  Term.isDefaultGraph(graph) &&
  Term.isNamedNode(predicate) &&
  Term.isResource(subject) &&
  (Term.isResource(object) || Term.isLiteral(object));

/** @internal */
export const checkQuad = (quad: Term.Quad, trig: boolean): void => {
  if (isPlainQuad(quad)) return;
  if (Term.isTriple(quad.subject)) {
    throw new SerializeFailure(`Triple terms cannot be subjects in Turtle 1.2: ${quad.key}`);
  }
  if (!Term.isGround(quad))
    throw new SerializeFailure(`Cannot serialise non-ground quad ${quad.key}`);
  if (Term.isTriple(quad.object)) checkTriple(quad.object);
  if (!trig && !Term.isDefaultGraph(quad.graph)) {
    throw new SerializeFailure(`Turtle cannot represent quads in named graphs: ${quad.key}`);
  }
};

type Annotation =
  | { readonly _tag: 'Block'; readonly reifier: Term.BlankNode }
  | { readonly _tag: 'Id'; readonly reifier: Term.NamedNode | Term.BlankNode };

const isIdAnnotation = Predicate.isTagged('Id');

type StringSet = Set<string>;

/** The quads with the same subject. */
interface Description {
  readonly subject: Term.Resource;
  readonly quads: Array<Term.Quad>;
}

/** A graph's quads by subject. IRIs and blank nodes apart, by value, which builds no keys. */
interface Descriptions {
  readonly iris: Map<string, Description>;
  readonly blanks: Map<string, Description>;
}

const describe = (quads: ReadonlyArray<Term.Quad>): Descriptions => {
  const out: Descriptions = { iris: new Map(), blanks: new Map() };
  let last: Description = { subject: Term.blankNode(''), quads: [] };
  for (const quad of quads) {
    const { subject } = quad;
    // Refused by `checkQuad`
    if (Term.isTriple(subject)) continue;
    // Statements arrive grouped, and parsers share their nodes
    if (subject !== last.subject) {
      const group = Term.isBlankNode(subject) ? out.blanks : out.iris;
      const found = group.get(subject.value);
      last = found ?? { subject, quads: [] };
      if (found === undefined) group.set(subject.value, last);
    }
    last.quads.push(quad);
  }
  return out;
};

const quadsAbout = (group: Map<string, Description>, value: string): ReadonlyArray<Term.Quad> =>
  group.get(value)?.quads ?? [];

interface GraphPlan {
  readonly graph: Term.Graph;
  readonly described: Descriptions;
  /** Blank nodes rendered inline as `[ ... ]` at their single reference. */
  readonly inline: StringSet;
  /** List heads rendered as `( ... )`, with their items. */
  readonly lists: Map<string, ReadonlyArray<Term.Object>>;
  /** Blank nodes consumed as list cells (including heads). */
  readonly listCells: StringSet;
  /** Annotations keyed by the asserted quad's key. */
  readonly annotations: Map<string, Array<Annotation>>;
  /** Blank reifiers rendered inside `{| ... |}` blocks. */
  readonly blockReifiers: StringSet;
  /** Reifiers referenced as `~ id`. */
  readonly idReifiers: StringSet;
  /** Blank reifiers rendered as `<< s p o >>` subjects. */
  readonly reifiedSubjects: Map<string, Term.Triple>;
  /** Quads represented by syntax (annotations, lists) rather than written out (by identity). */
  readonly consumed: Set<Term.Quad>;
}

/** A predicate as it is written, and its place among all of a document's predicates. */
interface Verb {
  readonly iri: string;
  readonly rank: number;
  text: string;
}

interface Statement {
  readonly verb: Verb;
  readonly quad: Term.Quad;
}

/** Appends `value` to the list at `key`, creating the list on first use. */
const pushAt = <V>(map: Map<string, Array<V>>, key: string, value: V): void => {
  const list = Option.fromUndefinedOr(map.get(key));
  if (Option.isSome(list)) list.value.push(value);
  else map.set(key, [value]);
};

/**
 * Groups `values` by key, in order of first appearance, calling `onFirst`
 * with the first value of each group. A run of values with the same key
 * (statements arrive grouped) is appended without a lookup.
 */
const groupBy = <V>(
  values: ReadonlyArray<V>,
  keyOf: (value: V) => string,
  onFirst: (value: V, key: string) => void = () => undefined,
): Map<string, Array<V>> => {
  const groups = new Map<string, Array<V>>();
  let lastKey = '';
  let last: Array<V> = [];
  values.forEach((value) => {
    const key = keyOf(value);
    if (Array.isReadonlyArrayNonEmpty(last) && key === lastKey) {
      last.push(value);
      return;
    }
    const found = Option.fromUndefinedOr(groups.get(key));
    if (Option.isSome(found)) {
      found.value.push(value);
      last = found.value;
    } else {
      last = [value];
      groups.set(key, last);
      onFirst(value, key);
    }
    lastKey = key;
  });
  return groups;
};

/** The list at `key`, or an empty one. */
const listAt = <V>(map: Map<string, Array<V>>, key: string): ReadonlyArray<V> => map.get(key) ?? [];

/** A declared prefix, and whether it has been written. */
interface PrefixCandidate {
  readonly prefix: string;
  readonly ns: string;
  used: boolean;
}

const byNamespaceLength: Order.Order<PrefixCandidate> = Order.flip(
  Order.mapInput(Order.Number, (prefixCandidate: PrefixCandidate) => prefixCandidate.ns.length),
);

// -----------------------------------------------------------------------------
// Writer
// -----------------------------------------------------------------------------

/** @internal */
export class Writer {
  /** The prefixes, longest namespace first (in declaration order for equal lengths). */
  private readonly prefixes: ReadonlyArray<PrefixCandidate>;
  private readonly blanks = new Map<string, BlankInfo>();
  private readonly verbs = new Map<string, Verb>();
  /** The labels blank nodes are sorted by, worked out when two are first compared. */
  private canonical: Option.Option<Map<string, string>> = Option.none();
  /** The keys of the quads written, built when the first reifier is planned. */
  private assertedKeys: Option.Option<StringSet> = Option.none();
  private plan!: GraphPlan;
  private readonly labels = new Map<string, string>();
  private rendered: StringSet = new Set();

  readonly options: WriterOptions;
  private readonly quads: ReadonlyArray<Term.Quad>;
  private readonly relabel;
  constructor(options: WriterOptions, quads: ReadonlyArray<Term.Quad>, relabel = true) {
    this.options = options;
    this.quads = quads;
    this.relabel = relabel;
    const declared = new Map<string, string>();
    if (options.autoPrefixes) {
      Array.forEach(detectPrefixes(quads, options.baseIri), ([path, ns]) => {
        declared.set(path, ns);
      });
    }
    if (Option.isSome(options.prefixes)) {
      Iterable.forEach(PrefixMap.entries(options.prefixes.value), ([path, ns]) => {
        // A declared prefix replaces any detected one for the same namespace
        Array.forEach(
          Array.filter(
            Array.fromIterable(declared),
            ([query, other]) => other === ns && query !== path,
          ),
          ([query]) => {
            declared.delete(query);
          },
        );
        declared.set(path, ns);
      });
    }
    this.prefixes = Array.sort(
      Array.filter(
        Array.fromIterable(declared),
        ([path, ns]) => isPrefixName(path) && Lexical.isWritableIri(ns),
      ).map(([prefix, ns]): PrefixCandidate => ({ prefix, ns, used: false })),
      byNamespaceLength,
    );
    if (Option.isSome(options.baseIri) && !Lexical.isWritableIri(options.baseIri.value)) {
      throw new SerializeFailure(`Invalid base IRI <${options.baseIri.value}>`);
    }
  }

  write(): string {
    this.quads.forEach((quad) => {
      checkQuad(quad, this.options.trig);
      this.index(quad);
    });
    this.rankVerbs();
    const names = new Map<string, Term.Graph>();
    const byGraph = groupBy(
      this.quads,
      (quad) => quad.graph.key,
      (quad, key) => names.set(key, quad.graph),
    );
    const graphs = Array.sort(
      Array.fromIterable(names),
      Order.mapInput(this.byTerm, ([, graph]: readonly [string, Term.Graph]) => graph),
    ).map(([key, graph]) => ({ graph, quads: listAt(byGraph, key) }));
    const body = Array.reduce(graphs, '', (out, { graph, quads }) =>
      Term.isDefaultGraph(graph)
        ? out + this.writeGraph(graph, quads, 0)
        : // The graph name is labelled before its content
          `${out}${out === '' ? '' : '\n'}${this.term(graph)} {\n${this.writeGraph(graph, quads, 1)}}\n`,
    );
    return this.header() + body;
  }

  /** Numbers the document's predicates in the order they are written: `rdf:type`, then by IRI. */
  private rankVerbs(): void {
    const iris: StringSet = new Set();
    for (const { predicate } of this.quads) iris.add(predicate.value);
    iris.delete(RDF_TYPE);
    this.verbs.set(RDF_TYPE, { iri: RDF_TYPE, rank: 0, text: 'a' });
    Array.forEach(Array.sort(iris, Order.String), (iri, index) => {
      this.verbs.set(iri, { iri, rank: index + 1, text: '' });
    });
  }

  private verb(iri: string): Verb {
    const found = this.verbs.get(iri);
    // Every predicate has been ranked
    return found ?? { iri, rank: 0, text: '' };
  }

  /** What a term sorts by, after its kind: its key, were blank nodes labelled by their structure. */
  private sortKey(term: Term.Term): string {
    if (!Term.isBlankNode(term) && !Term.isTriple(term)) return term.key;
    const canonical = Option.getOrElse(this.canonical, () =>
      Isomorphism.relabeling(this.quads, 'b'),
    );
    this.canonical = Option.some(canonical);
    return Isomorphism.renamedKey(term, canonical);
  }

  private readonly byTerm: Order.Order<Term.Term> = (left, right) => {
    const order = compareKinds(left, right);
    if (order !== 0) return order;
    const leftKey = this.sortKey(left);
    const rightKey = this.sortKey(right);
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  };

  private readonly byStatement: Order.Order<Statement> = (left, right) =>
    left.verb === right.verb
      ? this.byTerm(left.quad.object, right.quad.object)
      : left.verb.rank < right.verb.rank
        ? -1
        : 1;

  private asserted(): StringSet {
    if (Option.isSome(this.assertedKeys)) return this.assertedKeys.value;
    const keys: StringSet = new Set();
    this.quads.forEach((quad) => keys.add(quad.key));
    this.assertedKeys = Option.some(keys);
    return keys;
  }

  private header(): string {
    const sparql = this.options.sparqlDirectives;
    const base = Option.match(this.options.baseIri, {
      onNone: () => '',
      onSome: (iri) =>
        sparql ? `BASE <${Term.escapeIri(iri)}>\n` : `@base <${Term.escapeIri(iri)}> .\n`,
    });
    const written = Array.sort(
      this.prefixes
        .filter(({ used }) => used)
        .map(({ prefix, ns }): readonly [string, string] => [prefix, ns]),
      byPrefixName,
    );
    const out =
      base +
      written
        .map(([path, ns]) =>
          sparql
            ? `PREFIX ${path}: <${Term.escapeIri(ns)}>\n`
            : `@prefix ${path}: <${Term.escapeIri(ns)}> .\n`,
        )
        .join('');
    return out === '' ? '' : `${out}\n`;
  }

  private info(blankNode: Term.BlankNode): BlankInfo {
    const found = this.blanks.get(blankNode.value);
    if (found !== undefined) return found;
    const info: BlankInfo = {
      objectRefs: [],
      inTripleTerm: false,
      asGraph: false,
      manyGraphs: false,
    };
    this.blanks.set(blankNode.value, info);
    return info;
  }

  private index(quad: Term.Quad): void {
    if (Term.isBlankNode(quad.subject)) {
      const info = this.info(quad.subject);
      info.subjectGraph ??= quad.graph.key;
      if (info.subjectGraph !== quad.graph.key) info.manyGraphs = true;
    }
    if (Term.isBlankNode(quad.object)) this.info(quad.object).objectRefs.push(quad);
    else if (Term.isTriple(quad.object)) {
      visitBlankNodes(quad.object, (blankNode) => {
        this.info(blankNode).inTripleTerm = true;
      });
    }
    if (Term.isBlankNode(quad.graph)) this.info(quad.graph).asGraph = true;
  }

  /** Whether a blank node is local to `graph` and appears in no triple term or graph name. */
  private isLocal(blankNode: Term.BlankNode, graph: Term.Graph): boolean {
    const info = this.info(blankNode);
    return (
      !info.inTripleTerm &&
      !info.asGraph &&
      !info.manyGraphs &&
      (info.subjectGraph === undefined || info.subjectGraph === graph.key)
    );
  }

  private planGraph(
    graph: Term.Graph,
    quads: ReadonlyArray<Term.Quad>,
    demoted: StringSet,
  ): GraphPlan {
    const described = describe(quads);
    const consumed = new Set<Term.Quad>();

    // Blank nodes referenced exactly once (as an object, in this graph), rendered inline.
    const inline: StringSet = new Set();
    quads.forEach((quad) => {
      const options = quad.object;
      if (!Term.isBlankNode(options) || demoted.has(options.value) || !this.isLocal(options, graph))
        return;
      const refs = this.info(options).objectRefs;
      if (refs.length === 1 && refs[0]?.graph.key === graph.key) inline.add(options.value);
    });

    // Well-formed collections.
    const lists = new Map<string, ReadonlyArray<Term.Object>>();
    const listCells: StringSet = new Set();
    const listShape = (label: string): Option.Option<readonly [Term.Object, Term.Object]> => {
      if (!inline.has(label)) return Option.none();
      const own = quadsAbout(described.blanks, label);
      if (own.length !== 2) return Option.none();
      const first = Array.findFirst(own, (quad) => quad.predicate.value === RDF_FIRST);
      const rest = Array.findFirst(own, (quad) => quad.predicate.value === RDF_REST);
      return Option.isSome(first) && Option.isSome(rest)
        ? Option.some<readonly [Term.Object, Term.Object]>([first.value.object, rest.value.object])
        : Option.none();
    };
    Iterable.forEach(this.verbs.has(RDF_REST) ? inline : [], (label) => {
      if (Option.isNone(listShape(label))) return;
      const ref = Array.head(this.info(Term.blankNode(label)).objectRefs);
      // Not the tail of another list cell.
      if (
        Option.isNone(ref) ||
        (ref.value.predicate.value === RDF_REST &&
          Term.isBlankNode(ref.value.subject) &&
          Option.isSome(listShape(ref.value.subject.value)))
      ) {
        return;
      }
      const items: Array<Term.Object> = [];
      const cells: Array<string> = [];
      const visited: StringSet = new Set();
      let current: string = label;
      let ok = false;
      for (;;) {
        const shape = listShape(current);
        if (Option.isNone(shape) || visited.has(current)) break;
        const [item, next] = shape.value;
        cells.push(current);
        visited.add(current);
        items.push(item);
        if (Term.isNamedNode(next) && next.value === RDF_NIL) {
          ok = true;
          break;
        }
        if (!Term.isBlankNode(next)) break;
        current = next.value;
      }
      if (!ok) return;
      lists.set(label, items);
      Array.forEach(cells, (cell) => {
        listCells.add(cell);
        Array.forEach(quadsAbout(described.blanks, cell), (quad) => {
          consumed.add(quad);
        });
      });
    });

    // Annotations and reified-triple subjects.
    const annotations = new Map<string, Array<Annotation>>();
    const blockReifiers: StringSet = new Set();
    const reifiedSubjects = new Map<string, Term.Triple>();
    const idReifiers: StringSet = new Set();
    /** A blank reifier of nothing else, described only here: written as a block or a subject. */
    const isStandalone = (blankNode: Term.BlankNode): boolean =>
      !demoted.has(blankNode.value) &&
      this.isLocal(blankNode, graph) &&
      Array.isReadonlyArrayEmpty(this.info(blankNode).objectRefs) &&
      quadsAbout(described.blanks, blankNode.value).filter(
        (quad) => quad.predicate.value === RDF_REIFIES && !consumed.has(quad),
      ).length === 1;
    Array.forEach(this.verbs.has(RDF_REIFIES) ? quads : [], (quad) => {
      if (quad.predicate.value !== RDF_REIFIES || !Term.isTriple(quad.object)) return;
      const triple = quad.object;
      if (Term.isTriple(triple.subject)) return;
      const subject = quad.subject;
      if (Term.isTriple(subject)) return;
      const assertedKey = new Term.Quad(triple.subject, triple.predicate, triple.object, graph).key;
      const isAsserted = this.asserted().has(assertedKey);
      if (Term.isBlankNode(subject) && isStandalone(subject)) {
        consumed.add(quad);
        if (isAsserted) {
          blockReifiers.add(subject.value);
          pushAt(annotations, assertedKey, { _tag: 'Block', reifier: subject });
        } else {
          reifiedSubjects.set(subject.value, triple);
        }
      } else if (
        isAsserted &&
        (Term.isNamedNode(subject) || (!inline.has(subject.value) && !listCells.has(subject.value)))
      ) {
        consumed.add(quad);
        if (Term.isBlankNode(subject)) idReifiers.add(subject.value);
        pushAt(annotations, assertedKey, { _tag: 'Id', reifier: subject });
      }
    });

    return {
      graph,
      described,
      inline,
      lists,
      listCells,
      annotations,
      blockReifiers,
      idReifiers,
      reifiedSubjects,
      consumed,
    };
  }

  private writeGraph(graph: Term.Graph, quads: ReadonlyArray<Term.Quad>, level: number): string {
    // Inline blank nodes and lists that rendering did not reach are written out, and re-planned
    const demoted: StringSet = new Set();
    let out = '';
    for (;;) {
      this.plan = this.planGraph(graph, quads, demoted);
      this.rendered = new Set();
      out = this.renderGraph(level);
      const before = demoted.size;
      Iterable.forEach(this.plan.inline, (label) => {
        if (!this.rendered.has(label) && !this.plan.listCells.has(label)) {
          demoted.add(label);
        }
      });
      Iterable.forEach(this.plan.lists.keys(), (label) => {
        if (!this.rendered.has(label)) demoted.add(label);
      });
      if (demoted.size === before) break;
    }
    return out;
  }

  /** The quads that are written out. */
  private unconsumed(quads: ReadonlyArray<Term.Quad>): ReadonlyArray<Term.Quad> {
    const { consumed } = this.plan;
    return consumed.size === 0 ? quads : quads.filter((quad) => !consumed.has(quad));
  }

  /** The subjects written at the top level, in order: IRIs, then blank nodes. */
  private roots(): ReadonlyArray<Description> {
    const { described, inline, listCells, blockReifiers } = this.plan;
    // By `<iri>`, as the keys sort, with the `<` they share left out
    const iris = new Map(
      Array.map(
        Array.fromIterable(described.iris.values()),
        (description) => [`${description.subject.value}>`, description] as const,
      ),
    );
    const blanks = Array.filter(
      Array.fromIterable(described.blanks),
      ([label]) => !inline.has(label) && !listCells.has(label) && !blockReifiers.has(label),
    ).map(([, description]) => description);
    return [
      ...Array.getSomes(
        Array.fromIterable(iris.keys())
          .toSorted()
          .map((key) => Option.fromUndefinedOr(iris.get(key))),
      ),
      ...Array.sort(
        blanks,
        Order.mapInput(this.byTerm, ({ subject }: Description) => subject),
      ),
    ];
  }

  private renderGraph(level: number): string {
    const plan = this.plan;
    const blocks = Array.flatMap(this.roots(), (description): ReadonlyArray<string> => {
      const root = description.subject;
      const quads = this.unconsumed(description.quads);
      const reified = Term.isBlankNode(root)
        ? Option.fromUndefinedOr(plan.reifiedSubjects.get(root.value))
        : Option.none<Term.Triple>();
      const head = Option.isSome(reified) ? this.reifiedTriple(reified.value) : this.term(root);
      if (Array.isReadonlyArrayEmpty(quads)) {
        return Option.isSome(reified) ? [`${this.pad(level)}${head} .\n`] : [];
      }
      if (
        Term.isBlankNode(root) &&
        Option.isNone(reified) &&
        !plan.idReifiers.has(root.value) &&
        Array.isReadonlyArrayEmpty(this.info(root).objectRefs) &&
        this.isLocal(root, plan.graph)
      ) {
        // An unreferenced blank node: `[ p o ] .`
        return [`${this.pad(level)}${this.bracketed('[', ']', quads, level)} .\n`];
      }
      return [`${this.pad(level)}${head} ${this.predicateObjectList(quads, level + 1)} .\n`];
    });
    return blocks.join(level === 0 ? '\n' : '');
  }

  private pad(level: number): string {
    return this.options.indent.repeat(level);
  }

  /** Renders `p o, o ; p o` with continuation lines at `level`. */
  private predicateObjectList(quads: ReadonlyArray<Term.Quad>, level: number): string {
    const statements = quads.map((quad): Statement => ({
      verb: this.verb(quad.predicate.value),
      quad,
    }));
    const sorted = statements.length < 2 ? statements : statements.toSorted(this.byStatement);
    const separator = ` ;\n${this.pad(level)}`;
    let out = '';
    let lastRank = -1;
    for (const { verb, quad } of sorted) {
      if (verb.rank === lastRank) out += ', ';
      else {
        if (lastRank !== -1) out += separator;
        if (verb.text === '') verb.text = this.iri(verb.iri);
        out += `${verb.text} `;
        lastRank = verb.rank;
      }
      out += this.objectWithAnnotations(quad, level);
    }
    return out;
  }

  private objectWithAnnotations(quad: Term.Quad, level: number): string {
    let out = this.object(quad.object, level);
    // A quad's key is built only when there are annotations to look up
    if (this.plan.annotations.size === 0) return out;
    const annotations = Option.fromUndefinedOr(this.plan.annotations.get(quad.key));
    if (Option.isNone(annotations)) return out;
    // An annotation block directly after a reifier would describe that
    // reifier, so blocks come first, then bare `~`, then `~ id`.
    let bare = '';
    let ids = '';
    Array.forEach(
      Array.sort(
        annotations.value,
        Order.mapInput(this.byTerm, (annotation: Annotation) => annotation.reifier),
      ),
      (annotation) => {
        if (isIdAnnotation(annotation)) {
          ids += ` ~ ${this.term(annotation.reifier)}`;
          return;
        }
        const own = this.unconsumed(
          quadsAbout(this.plan.described.blanks, annotation.reifier.value),
        );
        if (Array.isReadonlyArrayEmpty(own)) bare += ' ~';
        else out += ` ${this.bracketed('{|', '|}', own, level)}`;
      },
    );
    return out + bare + ids;
  }

  /** Renders a bracketed property list (`[ ... ]` or `{| ... |}`). */
  private bracketed(
    open: string,
    close: string,
    quads: ReadonlyArray<Term.Quad>,
    level: number,
  ): string {
    const single = this.predicateObjectList(quads, level + 1);
    if (single.length <= 60 && !single.includes('\n')) return `${open} ${single} ${close}`;
    return `${open}\n${this.pad(level + 1)}${single}\n${this.pad(level)}${close}`;
  }

  private object(options: Term.Object, level: number): string {
    if (Term.isBlankNode(options)) {
      const items = Option.fromUndefinedOr(this.plan.lists.get(options.value));
      if (Option.isSome(items) && !this.rendered.has(options.value)) {
        this.rendered.add(options.value);
        const rendered = items.value.map((item) => this.object(item, level));
        const oneLine = `( ${rendered.join(' ')} )`;
        return oneLine.length <= 80 && !oneLine.includes('\n')
          ? oneLine
          : `(\n${rendered.map((raw) => this.pad(level + 1) + raw).join('\n')}\n${this.pad(level)})`;
      }
      if (this.plan.inline.has(options.value) && !this.rendered.has(options.value)) {
        this.rendered.add(options.value);
        const own = this.unconsumed(quadsAbout(this.plan.described.blanks, options.value));
        if (Array.isReadonlyArrayEmpty(own)) return '[]';
        const only = own.length === 1 ? Array.head(own) : Option.none<Term.Quad>();
        if (
          Option.isSome(only) &&
          only.value.predicate.value === RDF_REIFIES &&
          Term.isTriple(only.value.object) &&
          !Term.isTriple(only.value.object.subject)
        ) {
          // A blank node whose only statement reifies a triple: `<< s p o >>`.
          return this.reifiedTriple(only.value.object);
        }
        return this.bracketed('[', ']', own, level);
      }
    }
    if (Term.isNamedNode(options) && options.value === RDF_NIL) return '()';
    return this.term(options);
  }

  private reifiedTriple(triple: Term.Triple): string {
    return `<< ${this.term(triple.subject)} ${this.predicate(triple.predicate)} ${this.term(triple.object)} >>`;
  }

  private predicate(namedNode: Term.NamedNode): string {
    return namedNode.value === RDF_TYPE ? 'a' : this.iri(namedNode.value);
  }

  /** Renders a term without any abbreviation that depends on context. */
  term(term: Term.Term): string {
    // Plain guards rather than a `Match`: this runs for every term written
    if (Term.isNamedNode(term)) return this.iri(term.value);
    if (Term.isBlankNode(term)) return `_:${this.label(term.value)}`;
    if (Term.isLiteral(term)) return this.literal(term);
    if (Term.isTriple(term)) {
      return `<<( ${this.term(term.subject)} ${this.predicate(term.predicate)} ${this.term(term.object)} )>>`;
    }
    throw new SerializeFailure(`Cannot serialise ${term._tag}`);
  }

  /** Output labels are assigned in order of first appearance. */
  private label(value: string): string {
    if (!this.relabel) return Lexical.blankNodeLabel(value);
    const found = Option.fromUndefinedOr(this.labels.get(value));
    if (Option.isSome(found)) return found.value;
    const label = `b${this.labels.size}`;
    this.labels.set(value, label);
    return label;
  }

  private literal(literal: Term.Literal): string {
    const dt = literal.datatype.value;
    if (literal.language === '') {
      if (
        (dt === XSD_INTEGER && INTEGER.test(literal.value)) ||
        (dt === XSD_DECIMAL && DECIMAL.test(literal.value)) ||
        (dt === XSD_DOUBLE && DOUBLE.test(literal.value)) ||
        (dt === XSD_BOOLEAN && (literal.value === 'true' || literal.value === 'false'))
      ) {
        return literal.value;
      }
    }
    const lexical = quoteString(literal.value);
    if (!Lexical.isWritableLanguage(literal)) {
      throw new SerializeFailure(`Invalid language tag or direction in ${literal.key}`);
    }
    if (literal.language !== '') {
      const language = literal.language.toLowerCase();
      return Option.isNone(literal.direction)
        ? `${lexical}@${language}`
        : `${lexical}@${language}--${literal.direction.value}`;
    }
    if (dt === Term.XSD_STRING) return lexical;
    return `${lexical}^^${this.iri(dt)}`;
  }

  iri(iri: string): string {
    // The longest namespace whose local part can be written as a prefixed name
    for (const candidate of this.prefixes) {
      if (!iri.startsWith(candidate.ns)) continue;
      const local = iri.slice(candidate.ns.length);
      // A writable namespace and a plain local name make a writable IRI
      if (PLAIN_LOCAL.test(local)) {
        candidate.used = true;
        return `${candidate.prefix}:${local}`;
      }
      const encoded = encodeLocalName(local);
      if (Option.isSome(encoded) && Lexical.isWritableIri(iri)) {
        candidate.used = true;
        return `${candidate.prefix}:${encoded.value}`;
      }
    }
    if (!Lexical.isWritableIri(iri)) throw new SerializeFailure(`Invalid or relative IRI <${iri}>`);
    if (Option.isSome(this.options.baseIri)) {
      const relative = Iri.relativize(iri, this.options.baseIri.value);
      if (Option.isSome(relative)) return `<${Term.escapeIri(relative.value)}>`;
    }
    return `<${Term.escapeIri(iri)}>`;
  }
}

/** Term kinds in writing order; anything else (a variable) sorts last. */
const tagRank: Record.ReadonlyRecord<string, number> = {
  DefaultGraph: 0,
  NamedNode: 1,
  BlankNode: 2,
  Literal: 3,
  Triple: 4,
};

/** The value of a numeric literal, or `NaN`. */
const numericValue = (literal: Term.Literal): number => {
  const dt = literal.datatype.value;
  return dt === XSD_INTEGER || dt === XSD_DECIMAL || dt === XSD_DOUBLE
    ? Number(literal.value)
    : NaN;
};

/** Orders numbers by value, before whatever is not a number. */
const compareNumbers = (left: number, right: number): -1 | 0 | 1 => {
  if (Number.isNaN(left)) return Number.isNaN(right) ? 0 : 1;
  if (Number.isNaN(right)) return -1;
  return left === right ? 0 : left < right ? -1 : 1;
};

/** Orders terms by kind, and literals with numeric ones first, by value. */
const compareKinds: Order.Order<Term.Term> = (left, right) => {
  const ra = tagRank[left._tag] ?? 5;
  const rb = tagRank[right._tag] ?? 5;
  if (ra !== rb) return ra < rb ? -1 : 1;
  return Term.isLiteral(left) && Term.isLiteral(right)
    ? compareNumbers(numericValue(left), numericValue(right))
    : 0;
};

/** Prefix declarations by prefix name. */
export const byPrefixName: Order.Order<readonly [string, string]> = Order.mapInput(
  Order.String,
  ([prefix]: readonly [string, string]) => prefix,
);

/** Counts the namespaces of the IRIs in `term` (and in its datatype and triple terms). */
const countNamespaces = (term: Term.Term, counts: Map<string, { count: number }>): void => {
  // Plain guards rather than a `Match`: this runs for every term of every quad
  if (Term.isNamedNode(term)) {
    const largest = Math.max(term.value.lastIndexOf('#'), term.value.lastIndexOf('/'));
    if (largest <= 0) return;
    const ns = term.value.slice(0, largest + 1);
    if (
      !Lexical.isAbsoluteIri(ns) ||
      Option.isNone(encodeLocalName(term.value.slice(largest + 1)))
    ) {
      return;
    }
    const found = Option.fromUndefinedOr(counts.get(ns));
    if (Option.isSome(found)) found.value.count += 1;
    else counts.set(ns, { count: 1 });
  } else if (Term.isLiteral(term)) {
    if (term.language === '' && term.datatype.value !== Term.XSD_STRING) {
      countNamespaces(term.datatype, counts);
    }
  } else if (Term.isTriple(term)) {
    countNamespaces(term.subject, counts);
    countNamespaces(term.predicate, counts);
    countNamespaces(term.object, counts);
  }
};

/** Well-known namespaces by IRI, with their usual prefixes. */
const knownPrefixes = new Map(
  Record.toEntries(commonPrefixes).map(([path, ns]): readonly [string, string] => [ns, path]),
);

/**
 * Finds namespaces worth declaring: well-known vocabularies that are used,
 * plus any namespace used by at least two IRIs.
 */
const detectPrefixes = (
  quads: ReadonlyArray<Term.Quad>,
  baseIri: Option.Option<string>,
): Array<readonly [string, string]> => {
  // Namespaces under the base IRI are better written as relative IRIs.
  const baseDir = Option.map(baseIri, (iri) => iri.slice(0, iri.lastIndexOf('/') + 1));
  const counts = new Map<string, { count: number }>();
  quads.forEach((quad) => {
    countNamespaces(quad.subject, counts);
    countNamespaces(quad.predicate, counts);
    countNamespaces(quad.object, counts);
    countNamespaces(quad.graph, counts);
  });
  let total = 0;
  return Array.flatMap(
    Array.sort(
      counts,
      Order.mapInput(Order.String, ([ns]: readonly [string, { count: number }]) => ns),
    ),
    ([ns, { count }]): ReadonlyArray<readonly [string, string]> => {
      const name = Option.fromUndefinedOr(knownPrefixes.get(ns));
      if (Option.isSome(name)) return [[name.value, ns]];
      if (Option.isSome(baseDir) && baseDir.value.includes('//') && ns.startsWith(baseDir.value)) {
        return [];
      }
      return count >= 2 ? [[`ns${total++}`, ns]] : [];
    },
  );
};

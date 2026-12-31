/**
 * ShExR: the RDF representation of ShEx schemas (vocabulary
 * `http://www.w3.org/ns/shex#`). Reads a schema from a core `Dataset` and
 * writes a schema as RDF quads.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Schema from 'effect/Schema';
import * as Dataset from '../Dataset.ts';
import * as Term from '../Term.ts';
import { ShExRError } from './ShExError.ts';
import * as ShExJ from './ShExJ.ts';

/**
 * The ShEx vocabulary namespace.
 *
 * @since 0.1.0
 * @category constants
 */
export const SX = 'http://www.w3.org/ns/shex#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

const sx = (local: string) => Term.namedNode(SX + local);
const rdfType = Term.namedNode(`${RDF}type`);
const rdfFirst = Term.namedNode(`${RDF}first`);
const rdfRest = Term.namedNode(`${RDF}rest`);
const rdfNil = Term.namedNode(`${RDF}nil`);

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

class Fail extends Error {}

const integerFacetNames = [
  'length',
  'minlength',
  'maxlength',
  'totaldigits',
  'fractiondigits',
] as const;
const rangeFacetNames = ['mininclusive', 'minexclusive', 'maxinclusive', 'maxexclusive'] as const;
// In the order the reader has always read them.
const numericFacetNames = [
  'length',
  'minlength',
  'maxlength',
  'mininclusive',
  'minexclusive',
  'maxinclusive',
  'maxexclusive',
  'totaldigits',
  'fractiondigits',
] as const;

const valueSetTypes = MutableHashSet.make(
  'IriStem',
  'IriStemRange',
  'LiteralStem',
  'LiteralStemRange',
  'Language',
  'LanguageStem',
  'LanguageStemRange',
);

const decodeValueSetValue = Schema.decodeUnknownOption(ShExJ.ValueSetValueSchema);

/** A stem or stem-range value as read, before it is checked against its kind. */
interface RawValueSetValue {
  readonly type: string;
  readonly stem: string | ShExJ.Wildcard;
  readonly exclusions?: ReadonlyArray<string | { readonly type: string; readonly stem: string }>;
}

/** The fields a ShExJ object may carry its semantic actions and annotations in. */
interface Meta {
  semActs?: ReadonlyArray<ShExJ.SemAct>;
  annotations?: ReadonlyArray<ShExJ.Annotation>;
}

// -----------------------------------------------------------------------------
// Reading
// -----------------------------------------------------------------------------

class Reader {
  readonly teDefined = MutableHashSet.empty<string>();
  readonly teUses = MutableHashMap.empty<string, number>();

  readonly expressionSites = MutableHashSet.empty<string>();

  readonly dataset: Dataset.Dataset;
  constructor(dataset: Dataset.Dataset) {
    this.dataset = dataset;
    Dataset.match(dataset, { predicate: sx('expression') }).forEach((quad) => {
      this.countUse(quad.object);
      MutableHashSet.add(this.expressionSites, quad.object.key);
    });
    Dataset.match(dataset, { predicate: rdfFirst }).forEach((quad) => this.countUse(quad.object));
  }

  uses(term: Term.Term): number {
    return Option.getOrElse(MutableHashMap.get(this.teUses, term.key), () => 0);
  }

  countUse(term: Term.Term): void {
    MutableHashMap.set(this.teUses, term.key, this.uses(term) + 1);
  }

  fail(message: string): never {
    throw new Fail(message);
  }

  types(term: Term.Term): ReadonlyArray<string> {
    if (!Term.isResource(term)) return [];
    return Dataset.objectsOf(this.dataset, term, rdfType).map((target) =>
      Term.isNamedNode(target) ? target.value : '',
    );
  }

  hasType(term: Term.Term, local: string): boolean {
    return this.types(term).includes(SX + local);
  }

  one(term: Term.Term, path: string): Option.Option<Term.Object> {
    if (!Term.isResource(term)) return Option.none();
    const os = Dataset.objectsOf(this.dataset, term, sx(path));
    if (os.length > 1) this.fail(`${term.key} has several sx:${path} values`);
    return Array.head(os);
  }

  /** The value of a required property. */
  required(term: Term.Term, path: string, message: string): Term.Object {
    return Option.getOrElse(this.one(term, path), () => this.fail(message));
  }

  all(term: Term.Term, path: string): ReadonlyArray<Term.Object> {
    if (!Term.isResource(term)) return [];
    return Dataset.objectsOf(this.dataset, term, sx(path));
  }

  list(option: Option.Option<Term.Object>): ReadonlyArray<Term.Object> {
    return Option.match(option, {
      onNone: () => [],
      onSome: (head) =>
        Option.getOrElse(Dataset.list(this.dataset, head), () =>
          this.fail(`${head.key} is not a well-formed RDF list`),
        ),
    });
  }

  label(term: Term.Term): string {
    if (Term.isNamedNode(term)) return term.value;
    if (Term.isBlankNode(term)) return `_:${term.value}`;
    return this.fail(`${term.key} cannot be a label`);
  }

  iri(option: Option.Option<Term.Term>, what: string): string {
    const orUndefined = Option.getOrUndefined(option);
    if (!Term.isNamedNode(orUndefined)) return this.fail(`expected an IRI for ${what}`);
    return orUndefined.value;
  }

  str(option: Option.Option<Term.Term>, what: string): string {
    const orUndefined = Option.getOrUndefined(option);
    if (!Term.isLiteral(orUndefined)) return this.fail(`expected a literal for ${what}`);
    return orUndefined.value;
  }

  num(option: Option.Option<Term.Term>, what: string): number {
    const numberValue = Number(this.str(option, what));
    if (Number.isNaN(numberValue)) this.fail(`expected a number for ${what}`);
    return numberValue;
  }

  bool(option: Option.Option<Term.Term>): boolean {
    return Option.exists(
      option,
      (term) => Term.isLiteral(term) && (term.value === 'true' || term.value === '1'),
    );
  }

  objectValue(term: Term.Term): ShExJ.ObjectValue {
    if (Term.isNamedNode(term)) return term.value;
    if (Term.isLiteral(term)) {
      if (term.language !== '') return { value: term.value, language: term.language };
      if (term.datatype.value === `${XSD}string`) return { value: term.value };
      return { value: term.value, type: term.datatype.value };
    }
    return this.fail(`${term.key} is not an IRI or literal`);
  }

  annotations(term: Term.Term): Option.Option<ReadonlyArray<ShExJ.Annotation>> {
    return Option.map(this.one(term, 'annotation'), (item) =>
      this.list(Option.some(item)).map((value) => ({
        type: 'Annotation',
        predicate: this.iri(this.one(value, 'predicate'), 'sx:predicate'),
        object: this.objectValue(this.required(value, 'object', 'annotation without sx:object')),
      })),
    );
  }

  meta(term: Term.Term, out: Meta): void {
    const acts = this.semActsOf(term, 'semActs');
    const annots = this.annotations(term);
    if (Option.isSome(acts)) out.semActs = acts.value;
    if (Option.isSome(annots)) out.annotations = annots.value;
  }

  /** A shape expression or a reference to a declaration. */
  shapeDeclOrExpr(term: Term.Term): ShExJ.ShapeExprOrRef {
    const types = this.types(term);
    if (types.includes(`${SX}ShapeDecl`) || Array.isReadonlyArrayEmpty(types))
      return this.label(term);
    return this.shapeExpr(term);
  }

  shapeExpr(term: Term.Term): ShExJ.ShapeExpr {
    const types = this.types(term);
    if (types.includes(`${SX}ShapeOr`) || types.includes(`${SX}ShapeAnd`)) {
      const type = types.includes(`${SX}ShapeOr`) ? 'ShapeOr' : 'ShapeAnd';
      return {
        type,
        shapeExprs: this.list(this.one(term, 'shapeExprs')).map((item) =>
          this.shapeDeclOrExpr(item),
        ),
      };
    }
    if (types.includes(`${SX}ShapeNot`))
      return {
        type: 'ShapeNot',
        shapeExpr: this.shapeDeclOrExpr(
          this.required(term, 'shapeExpr', 'ShapeNot without sx:shapeExpr'),
        ),
      };
    if (types.includes(`${SX}ShapeExternal`)) return { type: 'ShapeExternal' };
    if (types.includes(`${SX}NodeConstraint`)) return this.nodeConstraint(term);
    if (types.includes(`${SX}Shape`)) return this.shape(term);
    return this.fail(`${term.key} is not a shape expression`);
  }

  nodeConstraint(term: Term.Term): ShExJ.NodeConstraint {
    const nc: Mutable<ShExJ.NodeConstraint> = { type: 'NodeConstraint' };
    const kind = this.one(term, 'nodeKind');
    if (Option.isSome(kind)) {
      const sliceText = this.iri(kind, 'sx:nodeKind').slice(SX.length);
      if (
        sliceText !== 'iri' &&
        sliceText !== 'bnode' &&
        sliceText !== 'literal' &&
        sliceText !== 'nonliteral'
      )
        this.fail(`unknown node kind ${kind.value.key}`);
      nc.nodeKind = sliceText;
    }
    const dt = this.one(term, 'datatype');
    if (Option.isSome(dt)) nc.datatype = this.iri(dt, 'sx:datatype');
    numericFacetNames.forEach((numericFacetName) => {
      const option = this.one(term, numericFacetName);
      if (Option.isSome(option)) nc[numericFacetName] = this.num(option, `sx:${numericFacetName}`);
    });
    const pattern = this.one(term, 'pattern');
    if (Option.isSome(pattern)) nc.pattern = this.str(pattern, 'sx:pattern');
    const flags = this.one(term, 'flags');
    if (Option.isSome(flags)) nc.flags = this.str(flags, 'sx:flags');
    const values = this.one(term, 'values');
    if (Option.isSome(values))
      nc.values = this.list(values).map((value) => this.valueSetValue(value));
    this.meta(term, nc);
    return nc;
  }

  stem(term: Term.Term): string | ShExJ.Wildcard {
    if (this.hasType(term, 'Wildcard')) return { type: 'Wildcard' };
    return Term.isNamedNode(term) ? term.value : this.str(Option.some(term), 'sx:stem');
  }

  valueSetValue(term: Term.Term): ShExJ.ValueSetValue {
    if (Term.isLiteral(term)) return this.objectValue(term);
    const found = Array.findFirst(
      this.types(term).map((type) => type.slice(SX.length)),
      (text) => MutableHashSet.has(valueSetTypes, text),
    );
    if (Option.isNone(found) || Term.isNamedNode(term)) return this.objectValue(term);
    const foundValue = found.value;
    const stem = () => this.stem(this.required(term, 'stem', `${foundValue} without sx:stem`));
    const exclusions = () =>
      this.list(this.one(term, 'exclusion')).map((entry) =>
        Term.isLiteral(entry) || Term.isNamedNode(entry)
          ? entry.value
          : {
              type: (this.types(entry)[0] ?? `${SX}IriStem`).slice(SX.length),
              stem: this.str(this.one(entry, 'stem'), 'sx:stem'),
            },
      );
    // The stem kinds carry a string stem, the stem-range kinds a stem and their exclusions.
    const decoded = (value: RawValueSetValue): ShExJ.ValueSetValue =>
      Option.getOrElse(decodeValueSetValue(value), () =>
        this.fail(`${term.key} is not a well-formed ${foundValue}`),
      );
    return Match.value(foundValue).pipe(
      Match.withReturnType<ShExJ.ValueSetValue>(),
      Match.when(Match.is('IriStem', 'LiteralStem', 'LanguageStem'), (kind) =>
        decoded({ type: kind, stem: stem() }),
      ),
      Match.when(Match.is('IriStemRange', 'LiteralStemRange', 'LanguageStemRange'), (kind) =>
        decoded({ type: kind, stem: stem(), exclusions: exclusions() }),
      ),
      Match.when('Language', () => ({
        type: 'Language',
        languageTag: this.str(this.one(term, 'languageTag'), 'sx:languageTag'),
      })),
      Match.orElse((kind) => this.fail(`unknown value set value type ${kind}`)),
    );
  }

  shape(term: Term.Term): ShExJ.Shape {
    const shape: Mutable<ShExJ.Shape> = { type: 'Shape' };
    const ext = this.one(term, 'extends');
    if (Option.isSome(ext))
      shape.extends = this.list(ext).map((item) => this.shapeDeclOrExpr(item));
    const closed = this.one(term, 'closed');
    if (Option.isSome(closed)) shape.closed = this.bool(closed);
    const extra = this.all(term, 'extra');
    if (Array.isReadonlyArrayNonEmpty(extra))
      shape.extra = Array.sort(
        extra.map((entry) => this.iri(Option.some(entry), 'sx:extra')),
        Order.String,
      );
    const expr = this.one(term, 'expression');
    if (Option.isSome(expr)) shape.expression = this.tripleExpr(expr.value, true);
    this.meta(term, shape);
    return shape;
  }

  /**
   * Reads a triple expression. A labelled expression used in several places
   * is defined (with its `id`) at the first shape's `sx:expression` that
   * uses it, or else at its first use, and referenced elsewhere.
   */
  tripleExpr(term: Term.Term, viaExpression = false): ShExJ.TripleExprOrRef {
    const types = this.types(term);
    const labelled = Term.isNamedNode(term) || this.uses(term) > 1;
    if (labelled) {
      const label = this.label(term);
      if (MutableHashSet.has(this.teDefined, label) || Array.isReadonlyArrayEmpty(types))
        return label;
      if (!viaExpression && MutableHashSet.has(this.expressionSites, term.key)) return label;
      MutableHashSet.add(this.teDefined, label);
    }
    let te: Mutable<ShExJ.TripleExpr>;
    if (types.includes(`${SX}TripleConstraint`)) {
      const tc: Mutable<ShExJ.TripleConstraint> = {
        type: 'TripleConstraint',
        predicate: this.iri(this.one(term, 'predicate'), 'sx:predicate'),
      };
      const inverse = this.one(term, 'inverse');
      if (Option.isSome(inverse)) tc.inverse = this.bool(inverse);
      const ve = this.one(term, 'valueExpr');
      if (Option.isSome(ve)) tc.valueExpr = this.shapeDeclOrExpr(ve.value);
      te = tc;
    } else if (types.includes(`${SX}EachOf`) || types.includes(`${SX}OneOf`)) {
      te = {
        type: types.includes(`${SX}EachOf`) ? 'EachOf' : 'OneOf',
        expressions: this.list(this.one(term, 'expressions')).map((item) => this.tripleExpr(item)),
      };
    } else return this.fail(`${term.key} is not a triple expression`);
    const min = this.one(term, 'min');
    if (Option.isSome(min)) te.min = this.num(min, 'sx:min');
    const max = this.one(term, 'max');
    if (Option.isSome(max)) te.max = this.num(max, 'sx:max');
    this.meta(term, te);
    // A labelled triple expression is the expression with its `id`.
    return labelled ? { id: this.label(term), ...te } : te;
  }

  schema(): ShExJ.Schema {
    const roots = Dataset.match(this.dataset, { predicate: rdfType, object: sx('Schema') });
    const root = Option.getOrElse(
      Option.filter(Array.head(roots), () => roots.length === 1),
      () => this.fail(`expected exactly one sx:Schema, found ${roots.length}`),
    ).subject;
    const schema: Mutable<ShExJ.Schema> = { type: 'Schema' };
    const imports = this.one(root, 'imports');
    if (Option.isSome(imports))
      schema.imports = this.list(imports).map((item) => this.iri(Option.some(item), 'sx:imports'));
    const startActs = this.semActsOf(root, 'startActs');
    if (Option.isSome(startActs)) schema.startActs = startActs.value;
    const start = this.one(root, 'start');
    if (Option.isSome(start)) schema.start = this.shapeDeclOrExpr(start.value);
    const shapes = this.one(root, 'shapes');
    if (Option.isSome(shapes)) {
      schema.shapes = this.list(shapes).map((data) => {
        const decl: Mutable<ShExJ.ShapeDecl> = {
          type: 'ShapeDecl',
          id: this.label(data),
          shapeExpr: { type: 'Shape' },
        };
        const abstract = this.one(data, 'abstract');
        if (Option.isSome(abstract) && this.bool(abstract)) decl.abstract = true;
        const restricts = this.one(data, 'restricts');
        if (Option.isSome(restricts))
          decl.restricts = this.list(restricts).map((item) => this.shapeDeclOrExpr(item));
        decl.shapeExpr = this.shapeDeclOrExpr(
          this.required(data, 'shapeExpr', `${data.key} has no sx:shapeExpr`),
        );
        return decl;
      });
    }
    return schema;
  }

  semActsOf(term: Term.Term, path: string): Option.Option<ReadonlyArray<ShExJ.SemAct>> {
    return Option.map(this.one(term, path), (item) =>
      this.list(Option.some(item)).map((value) => {
        const act: Mutable<ShExJ.SemAct> = {
          type: 'SemAct',
          name: this.iri(this.one(value, 'name'), 'sx:name'),
        };
        const code = this.one(value, 'code');
        if (Option.isSome(code)) act.code = this.str(code, 'sx:code');
        return act;
      }),
    );
  }
}

/**
 * Reads the ShExR schema contained in a dataset (which must have exactly one
 * node of type `sx:Schema`).
 *
 * @since 0.1.0
 * @category reading
 */
export const fromDataset = (dataset: Dataset.Dataset): Effect.Effect<ShExJ.Schema, ShExRError> =>
  Effect.try({
    try: () => new Reader(dataset).schema(),
    catch: (entry) =>
      new ShExRError({
        message:
          Predicate.hasProperty(entry, 'message') && Predicate.isString(entry.message)
            ? entry.message
            : String(entry),
      }),
  });

// -----------------------------------------------------------------------------
// Writing
// -----------------------------------------------------------------------------

const labelTerm = (label: string): Term.NamedNode | Term.BlankNode =>
  label.startsWith('_:') ? Term.blankNode(label.slice(2)) : Term.namedNode(label);

const integerLiteral = (value: number) =>
  Term.literal(String(value), Term.namedNode(`${XSD}integer`));

const numericLiteral = (value: number) =>
  Number.isInteger(value)
    ? integerLiteral(value)
    : Term.literal(String(value), Term.namedNode(`${XSD}decimal`));

const booleanLiteral = (flag: boolean) =>
  Term.literal(String(flag), Term.namedNode(`${XSD}boolean`));

const objectValueTerm = (objectValue: ShExJ.ObjectValue): Term.Object =>
  Predicate.isString(objectValue)
    ? Term.namedNode(objectValue)
    : objectValue.language !== undefined
      ? Term.literal(objectValue.value, objectValue.language)
      : objectValue.type !== undefined
        ? Term.literal(objectValue.value, Term.namedNode(objectValue.type))
        : Term.literal(objectValue.value);

/**
 * Writes a schema as ShExR quads (in the default graph). Blank nodes are
 * generated for anonymous expressions.
 *
 * @since 0.1.0
 * @category writing
 */
export const toQuads = (schema: ShExJ.Schema): ReadonlyArray<Term.Quad> => {
  const quads: Array<Term.Quad> = [];
  const add = (subject: Term.Subject, namedNode: Term.NamedNode, options: Term.Object) =>
    quads.push(Term.quad(subject, namedNode, options));
  const list = (items: ReadonlyArray<Term.Object>): Term.Object => {
    const cells = items.map(() => Term.blankNode());
    Array.zip(cells, items).forEach(([cell, item], index) => {
      add(cell, rdfFirst, item);
      add(cell, rdfRest, cells[index + 1] ?? rdfNil);
    });
    return Option.getOrElse(Array.head(cells), (): Term.Object => rdfNil);
  };
  const meta = (
    subject: Term.Subject,
    item: { semActs?: ReadonlyArray<ShExJ.SemAct>; annotations?: ReadonlyArray<ShExJ.Annotation> },
  ) => {
    if (item.semActs !== undefined) add(subject, sx('semActs'), semActs(item.semActs));
    if (item.annotations !== undefined)
      add(
        subject,
        sx('annotation'),
        list(
          item.annotations.map((annotation) => {
            const blankNode = Term.blankNode();
            add(blankNode, rdfType, sx('Annotation'));
            add(blankNode, sx('predicate'), Term.namedNode(annotation.predicate));
            add(blankNode, sx('object'), objectValueTerm(annotation.object));
            return blankNode;
          }),
        ),
      );
  };
  const semActs = (acts: ReadonlyArray<ShExJ.SemAct>) =>
    list(
      acts.map((act) => {
        const blankNode = Term.blankNode();
        add(blankNode, rdfType, sx('SemAct'));
        add(blankNode, sx('name'), Term.namedNode(act.name));
        if (act.code !== undefined) add(blankNode, sx('code'), Term.literal(act.code));
        return blankNode;
      }),
    );
  const stem = (state: string | ShExJ.Wildcard, iri: boolean): Term.Object => {
    if (!Predicate.isString(state)) {
      const blankNode = Term.blankNode();
      add(blankNode, rdfType, sx('Wildcard'));
      return blankNode;
    }
    return iri ? Term.literal(state, Term.namedNode(`${XSD}anyURI`)) : Term.literal(state);
  };
  const valueSetValue = (value: ShExJ.ValueSetValue): Term.Object => {
    if (Predicate.isString(value) || !('type' in value) || 'value' in value)
      // SAFETY: a value without `type`, or with a `value`, is an object value in ShExJ.
      return objectValueTerm(value);
    const blankNode = Term.blankNode();
    add(blankNode, rdfType, sx(value.type));
    Match.value(value).pipe(
      Match.discriminator('type')('Language', (member) =>
        add(blankNode, sx('languageTag'), Term.literal(member.languageTag)),
      ),
      Match.discriminator('type')('IriStem', 'LiteralStem', 'LanguageStem', (member) =>
        add(blankNode, sx('stem'), stem(member.stem, false)),
      ),
      Match.orElse((member) => {
        add(blankNode, sx('stem'), stem(member.stem, false));
        const stemType = member.type.replace('Range', '');
        add(
          blankNode,
          sx('exclusion'),
          list(
            Array.map(member.exclusions, (exclusion) => {
              if (Predicate.isString(exclusion))
                return member.type === 'IriStemRange'
                  ? Term.namedNode(exclusion)
                  : Term.literal(exclusion);
              const blankNodeResult = Term.blankNode();
              add(blankNodeResult, rdfType, sx(stemType));
              add(blankNodeResult, sx('stem'), Term.literal(exclusion.stem));
              return blankNodeResult;
            }),
          ),
        );
      }),
    );
    return blankNode;
  };
  const shapeExpr = (shapeExprOrRef: ShExJ.ShapeExprOrRef, subject?: Term.Subject): Term.Object => {
    if (Predicate.isString(shapeExprOrRef)) return labelTerm(shapeExprOrRef);
    const currentSubject = subject ?? Term.blankNode();
    add(currentSubject, rdfType, sx(shapeExprOrRef.type));
    Match.value(shapeExprOrRef).pipe(
      Match.discriminator('type')('ShapeAnd', 'ShapeOr', (expr) =>
        add(currentSubject, sx('shapeExprs'), list(expr.shapeExprs.map((item) => shapeExpr(item)))),
      ),
      Match.discriminator('type')('ShapeNot', (expr) =>
        add(currentSubject, sx('shapeExpr'), shapeExpr(expr.shapeExpr)),
      ),
      Match.discriminator('type')('ShapeExternal', () => undefined),
      Match.discriminator('type')('NodeConstraint', (expr) => {
        if (expr.nodeKind !== undefined) add(currentSubject, sx('nodeKind'), sx(expr.nodeKind));
        if (expr.datatype !== undefined)
          add(currentSubject, sx('datatype'), Term.namedNode(expr.datatype));
        integerFacetNames.forEach((integerFacetName) => {
          const exprEntry = expr[integerFacetName];
          if (exprEntry !== undefined)
            add(currentSubject, sx(integerFacetName), integerLiteral(exprEntry));
        });
        rangeFacetNames.forEach((rangeFacetName) => {
          const exprEntry = expr[rangeFacetName];
          if (exprEntry !== undefined)
            add(currentSubject, sx(rangeFacetName), numericLiteral(exprEntry));
        });
        if (expr.pattern !== undefined)
          add(currentSubject, sx('pattern'), Term.literal(expr.pattern));
        if (expr.flags !== undefined) add(currentSubject, sx('flags'), Term.literal(expr.flags));
        if (expr.values !== undefined)
          add(currentSubject, sx('values'), list(expr.values.map(valueSetValue)));
        meta(currentSubject, expr);
      }),
      Match.discriminator('type')('Shape', (expr) => {
        if (expr.extends !== undefined)
          add(currentSubject, sx('extends'), list(expr.extends.map((extend) => shapeExpr(extend))));
        if (expr.closed !== undefined)
          add(currentSubject, sx('closed'), booleanLiteral(expr.closed));
        expr.extra?.forEach((path) => add(currentSubject, sx('extra'), Term.namedNode(path)));
        if (expr.expression !== undefined)
          add(currentSubject, sx('expression'), tripleExpr(expr.expression));
        meta(currentSubject, expr);
      }),
      Match.exhaustive,
    );
    return currentSubject;
  };
  const tripleExpr = (tripleExprOrRef: ShExJ.TripleExprOrRef): Term.Object => {
    if (Predicate.isString(tripleExprOrRef)) return labelTerm(tripleExprOrRef);
    const node =
      tripleExprOrRef.id !== undefined ? labelTerm(tripleExprOrRef.id) : Term.blankNode();
    add(node, rdfType, sx(tripleExprOrRef.type));
    if (tripleExprOrRef.type === 'TripleConstraint') {
      if (tripleExprOrRef.inverse !== undefined)
        add(node, sx('inverse'), booleanLiteral(tripleExprOrRef.inverse));
      add(node, sx('predicate'), Term.namedNode(tripleExprOrRef.predicate));
      if (tripleExprOrRef.valueExpr !== undefined)
        add(node, sx('valueExpr'), shapeExpr(tripleExprOrRef.valueExpr));
    } else {
      add(node, sx('expressions'), list(tripleExprOrRef.expressions.map(tripleExpr)));
    }
    if (tripleExprOrRef.min !== undefined)
      add(node, sx('min'), integerLiteral(tripleExprOrRef.min));
    if (tripleExprOrRef.max !== undefined)
      add(node, sx('max'), integerLiteral(tripleExprOrRef.max));
    meta(node, tripleExprOrRef);
    return node;
  };
  const root = Term.blankNode();
  add(root, rdfType, sx('Schema'));
  if (schema.imports !== undefined)
    add(root, sx('imports'), list(schema.imports.map((id) => Term.namedNode(id))));
  if (schema.startActs !== undefined) add(root, sx('startActs'), semActs(schema.startActs));
  if (schema.start !== undefined) add(root, sx('start'), shapeExpr(schema.start));
  if (schema.shapes !== undefined) {
    const decls = schema.shapes.map((shape) => {
      const node = labelTerm(shape.id);
      add(node, rdfType, sx('ShapeDecl'));
      if (shape.abstract !== undefined) add(node, sx('abstract'), booleanLiteral(shape.abstract));
      if (shape.restricts !== undefined)
        add(node, sx('restricts'), list(shape.restricts.map((restrict) => shapeExpr(restrict))));
      add(node, sx('shapeExpr'), shapeExpr(shape.shapeExpr));
      return node;
    });
    add(root, sx('shapes'), list(decls));
  }
  return quads;
};

/**
 * Writes a schema as a ShExR dataset.
 *
 * @since 0.1.0
 * @category writing
 */
export const toDataset = (schema: ShExJ.Schema): Dataset.Dataset =>
  Dataset.fromIterable(toQuads(schema));

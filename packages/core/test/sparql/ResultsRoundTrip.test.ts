import { describe, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as R from 'effect/Record';
import * as Schema from 'effect/Schema';
import { Term } from '@thomasfosterau/effect-rdf';
import { Xml } from '../../src/rdfxml/index.ts';
import * as Bindings from '../../src/sparql/Bindings.ts';
import * as Results from '../../src/sparql/Results.ts';

// Variable names: valid SPARQL VARNAMEs, some of them unusual.
const VARIABLES = ['s', 'o', 'x1', '_', 'é', 'a_b', '\u{1d11e}', '1st'];

const Row = Schema.Array(Schema.UndefinedOr(Term.GroundTermSchema)).check(
  Schema.isMaxLength(VARIABLES.length),
);

const Input = {
  width: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: VARIABLES.length })),
  rows: Schema.Array(Row).check(Schema.isMaxLength(6)),
};

const resultSet = (
  width: number,
  rows: ReadonlyArray<ReadonlyArray<Term.GroundTerm | undefined>>,
): Results.ResultSet => {
  const variables = VARIABLES.slice(0, width);
  return {
    _tag: 'ResultSet',
    variables,
    bindings: rows.map((row) => Bindings.make(R.fromEntries(variables.map((v, i) => [v, row[i]])))),
  };
};

// Blank-node labels are scoped to one document, so a format may relabel them, one to one.
const sameTerm = (
  a: Term.GroundTerm | undefined,
  b: Term.GroundTerm | undefined,
  labels: Record<string, string>,
): boolean => {
  if (a === undefined || b === undefined) return a === b;
  if (Term.isBlankNode(a) && Term.isBlankNode(b)) {
    if (R.has(labels, b.value)) return labels[b.value] === a.value;
    if (R.values(labels).includes(a.value)) return false;
    labels[b.value] = a.value;
    return true;
  }
  if (Term.isTriple(a) && Term.isTriple(b)) {
    return (
      sameTerm(a.subject, b.subject, labels) &&
      sameTerm(a.predicate, b.predicate, labels) &&
      sameTerm(a.object, b.object, labels)
    );
  }
  return a.key === b.key;
};

const same = (a: Results.ParsedResult, b: Results.ResultSet): boolean => {
  const labels: Record<string, string> = {};
  return (
    Predicate.isTagged(a, 'ResultSet') &&
    a.variables.join(' ') === b.variables.join(' ') &&
    a.bindings.length === b.bindings.length &&
    a.bindings.every((row, i) =>
      b.variables.every((v) =>
        sameTerm(
          Bindings.getUndefined(row, v),
          Bindings.getUndefined(b.bindings[i] ?? Bindings.empty, v),
          labels,
        ),
      ),
    )
  );
};

const xmlSafe = (t: Term.GroundTerm | undefined): boolean =>
  t === undefined ||
  (Term.isTriple(t) ? xmlSafe(t.subject) && xmlSafe(t.object) : Xml.isValidText(t.value));

const property = (codec: Results.ResultsCodec, keep: (t: Term.GroundTerm | undefined) => boolean) =>
  it.effect.prop(
    `${codec.format.name}: parse(serialize(results)) gives the same results`,
    Input,
    ({ width, rows }) =>
      Effect.gen(function* () {
        const input = resultSet(
          width,
          rows.map((row) => row.map((t) => (keep(t) ? t : undefined))),
        );
        const back = yield* codec.parse(codec.serializeString(input));
        return same(back, input);
      }),
    { arbitrary: { runs: 100 } },
  );

// Property: each results format that keeps terms whole (JSON, XML, TSV; CSV drops datatypes and
// languages by design) parses back what it wrote, over generated terms.
describe('results round trip (property)', () => {
  property(Results.Json, () => true);
  property(Results.Xml, xmlSafe);
  property(Results.Tsv, () => true);

  it.effect.prop(
    'boolean results round-trip in every format but CSV',
    { value: Schema.Boolean },
    ({ value }) =>
      Effect.gen(function* () {
        const outcomes = yield* Effect.forEach(
          [Results.Json, Results.Xml, Results.Tsv],
          (codec) => codec.parse(codec.serializeString({ _tag: 'Boolean', value })),
          { concurrency: 1 },
        );
        return outcomes.every((r) => Predicate.isTagged(r, 'Boolean') && r.value === value);
      }),
  );
});

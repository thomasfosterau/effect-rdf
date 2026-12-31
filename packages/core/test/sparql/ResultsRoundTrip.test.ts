import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { Term } from '@thomasfosterau/effect-rdf';
import { Xml } from '../../src/rdfxml/index.ts';
import * as Bindings from '../../src/sparql/Bindings.ts';
import * as Results from '../../src/sparql/Results.ts';

describe('SPARQL Results JSON', () => {
  const decode = Schema.decodeUnknownResult(Results.JsonResultsSchema);
  const toJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

  [
    { head: {} },
    { boolean: false },
    { results: { bindings: [] } },
    { head: {}, results: {} },
    { head: {}, boolean: false, results: { bindings: [] } },
    { head: {}, results: { bindings: [] }, boolean: true },
  ].forEach((doc) => {
    const input = toJson(doc);
    it.effect(`rejects ${input}`, () =>
      Effect.gen(function* () {
        expect(Result.isFailure(decode(doc))).toBe(true);
        const error = yield* Effect.flip(Results.Json.parse(input));
        expect(error).toBeInstanceOf(Results.ResultsParseError);
        expect(error.format).toBe('json');
      }),
    );
  });

  it.effect('accepts false and empty bindings without counting extension members', () =>
    Effect.gen(function* () {
      const ask = { boolean: false, head: {}, extra: 1 };
      const select = { head: { vars: ['x'] }, results: { bindings: [] } };
      expect(decode(ask)).toEqual(Result.succeed({ boolean: false, head: {} }));
      expect(decode(select)).toEqual(Result.succeed(select));
      expect(yield* Results.Json.parse(toJson(ask))).toEqual({ _tag: 'Boolean', value: false });
      expect(yield* Results.Json.parse(toJson(select))).toEqual({
        _tag: 'ResultSet',
        variables: ['x'],
        bindings: [],
      });
    }),
  );
});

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
    bindings: rows.map((row) =>
      Bindings.make(Record.fromEntries(variables.map((variable, index) => [variable, row[index]]))),
    ),
  };
};

// Blank-node labels are scoped to one document, so a format may relabel them, one to one.
const sameTerm = (
  firstGroundTerm: Term.GroundTerm | undefined,
  secondGroundTerm: Term.GroundTerm | undefined,
  labels: Record<string, string>,
): boolean => {
  if (firstGroundTerm === undefined || secondGroundTerm === undefined)
    return firstGroundTerm === secondGroundTerm;
  if (Term.isBlankNode(firstGroundTerm) && Term.isBlankNode(secondGroundTerm)) {
    if (Record.has(labels, secondGroundTerm.value))
      return labels[secondGroundTerm.value] === firstGroundTerm.value;
    if (Record.values(labels).includes(firstGroundTerm.value)) return false;
    labels[secondGroundTerm.value] = firstGroundTerm.value;
    return true;
  }
  if (Term.isTriple(firstGroundTerm) && Term.isTriple(secondGroundTerm)) {
    return (
      sameTerm(firstGroundTerm.subject, secondGroundTerm.subject, labels) &&
      sameTerm(firstGroundTerm.predicate, secondGroundTerm.predicate, labels) &&
      sameTerm(firstGroundTerm.object, secondGroundTerm.object, labels)
    );
  }
  return firstGroundTerm.key === secondGroundTerm.key;
};

const same = (parsedResult: Results.ParsedResult, second: Results.ResultSet): boolean => {
  const labels: Record<string, string> = {};
  return (
    Predicate.isTagged(parsedResult, 'ResultSet') &&
    parsedResult.variables.join(' ') === second.variables.join(' ') &&
    parsedResult.bindings.length === second.bindings.length &&
    parsedResult.bindings.every((row, index) =>
      second.variables.every((variable) =>
        sameTerm(
          Bindings.getUndefined(row, variable),
          Bindings.getUndefined(second.bindings[index] ?? Bindings.empty, variable),
          labels,
        ),
      ),
    )
  );
};

const xmlSafe = (groundTerm: Term.GroundTerm | undefined): boolean =>
  groundTerm === undefined ||
  (Term.isTriple(groundTerm)
    ? xmlSafe(groundTerm.subject) && xmlSafe(groundTerm.object)
    : Xml.isValidText(groundTerm.value));

const property = (codec: Results.ResultsCodec, keep: (t: Term.GroundTerm | undefined) => boolean) =>
  it.effect.prop(
    `${codec.format.name}: parse(serialize(results)) gives the same results`,
    Input,
    ({ width, rows }) =>
      Effect.gen(function* () {
        const input = resultSet(
          width,
          rows.map((row) => row.map((groundTerm) => (keep(groundTerm) ? groundTerm : undefined))),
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

        return outcomes.every(
          (outcome) => Predicate.isTagged(outcome, 'Boolean') && outcome.value === value,
        );
      }),
  );
});

/**
 * The Microdata to RDF test suite (`w3c/microdata-rdf`, `tests/`;
 * `scripts/fetch-test-suites.sh`). Each test's page is compared with its
 * Turtle result; the negative test must fail. Every test runs with the
 * suite's own registry over the note's default one. Skipped when the suite
 * is not present.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@effect/vitest';
import { Dataset, Isomorphism } from '@thomasfosterau/effect-rdf';
import { Microdata } from '@thomasfosterau/effect-rdf/structured';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Schema from 'effect/Schema';

const here = path.dirname(fileURLToPath(import.meta.url));
const suites = process.env['RDF_TEST_SUITES'] ?? path.resolve(here, '../../../../.test-suites');
const root = path.join(suites, 'microdata-rdf');
const tests = path.join(root, 'tests');
const exists = fs.existsSync(path.join(tests, 'manifest.jsonld'));
const BASE = 'http://w3c.github.io/microdata-rdf/tests/';

const TestCase = Schema.Struct({
  '@id': Schema.String,
  '@type': Schema.Array(Schema.String),
  name: Schema.String,
  comment: Schema.String,
  action: Schema.String,
  result: Schema.optional(Schema.String),
});
const Manifest = Schema.fromJsonString(
  Schema.Struct({ '@graph': Schema.Array(Schema.Struct({ entries: Schema.Array(TestCase) })) }),
);
const Names = Schema.Union([Schema.String, Schema.Array(Schema.String)]);
const RegistryFile = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Union([
      Schema.String,
      Schema.Struct({
        properties: Schema.optionalKey(
          Schema.Record(
            Schema.String,
            Schema.Struct({
              subPropertyOf: Schema.optionalKey(Names),
              equivalentProperty: Schema.optionalKey(Names),
            }),
          ),
        ),
      }),
    ]),
  ),
);

const readRegistry = (file: string): Microdata.Registry =>
  Record.fromEntries(
    Record.toEntries(Schema.decodeSync(RegistryFile)(fs.readFileSync(file, 'utf8'))).flatMap(
      ([prefix, entry]) => (Predicate.isString(entry) ? [] : [[prefix, entry]]),
    ),
  );

const cases = exists
  ? Schema.decodeSync(Manifest)(fs.readFileSync(path.join(tests, 'manifest.jsonld'), 'utf8'))[
      '@graph'
    ].flatMap((match) => match.entries)
  : [];
const registry: Microdata.Registry = exists
  ? {
      ...readRegistry(path.join(root, 'ns', 'md.json')),
      ...readRegistry(path.join(tests, 'test-registry.json')),
    }
  : {};

describe.skipIf(!exists)('Microdata to RDF test suite', () => {
  it('ships the default registry the suite publishes', () => {
    expect(readRegistry(path.join(root, 'ns', 'md.json'))).toStrictEqual(Microdata.defaultRegistry);
  });

  it.effect.each(cases.filter((test) => Predicate.isUndefined(test.result)))(
    '$name: $comment (fails)',
    (test) =>
      Effect.gen(function* () {
        const input = fs.readFileSync(path.join(tests, test.action), 'utf8');
        const parsed = yield* Effect.exit(
          Microdata.parse(input, { baseIri: `${BASE}${test.action}`, registry }),
        );
        expect(Exit.isFailure(parsed)).toBe(true);
      }),
  );

  it.effect.each(
    cases.flatMap((test) =>
      Predicate.isString(test.result) ? [{ ...test, result: test.result }] : [],
    ),
  )('$name: $comment', (test) =>
    Effect.gen(function* () {
      const input = fs.readFileSync(path.join(tests, test.action), 'utf8');
      const { dataset: actual } = yield* Microdata.parse(input, {
        baseIri: `${BASE}${test.action}`,
        registry,
      });
      const { dataset: expected } = yield* Turtle.parse(
        fs.readFileSync(path.join(tests, test.result), 'utf8'),
        { baseIri: `${BASE}${test.result}` },
      );
      expect(
        Isomorphism.isomorphic(actual, expected),
        `actual:\n${Dataset.toNQuads(actual)}\nexpected:\n${Dataset.toNQuads(expected)}`,
      ).toBe(true);
    }),
  );
});

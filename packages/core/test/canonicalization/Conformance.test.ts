/**
 * The W3C RDF Dataset Canonicalization test suite: each input's canonical
 * N-Quads document (compared as text) and issued identifiers map.
 */
import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Record from 'effect/Record';
import * as Schema from 'effect/Schema';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Canonicalization } from '../../src/canonicalization/index.ts';
import { NQuads } from '../../src/ntriples/index.ts';

const suites =
  process.env['RDF_TEST_SUITES'] ?? path.resolve(import.meta.dirname, '../../../../.test-suites');
const dir = path.join(suites, 'rdf-canon', 'tests');
const exists = fs.existsSync(dir);

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    entries: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        type: Schema.Literals([
          'rdfc:RDFC10EvalTest',
          'rdfc:RDFC10MapTest',
          'rdfc:RDFC10NegativeEvalTest',
        ]),
        name: Schema.String,
        hashAlgorithm: Schema.optionalKey(Schema.Literals(['SHA256', 'SHA384'])),
        action: Schema.String,
        result: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);
type Entry = (typeof Manifest)['Type']['entries'][number];

const IssuedIdentifiers = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));

const read = (file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');

describe.skipIf(!exists)('RDFC-1.0 conformance', () => {
  const entries = exists ? Schema.decodeSync(Manifest)(read('manifest.jsonld')).entries : [];

  it('has entries', () => {
    expect(entries).toHaveLength(86);
  });

  const load = Effect.fnUntraced(function* ({
    action,
    hashAlgorithm,
  }: Pick<Entry, 'action' | 'hashAlgorithm'>) {
    const { dataset } = yield* NQuads.parse(read(action), { blankNodePrefix: '' });

    return yield* Canonicalization.canonicalize(dataset, {
      hashAlgorithm: hashAlgorithm === 'SHA384' ? 'SHA-384' : 'SHA-256',
    });
  });

  const ofType = (type: Entry['type']) =>
    entries
      .filter((entry) => entry.type === type)
      .map(({ id, name, hashAlgorithm, action, result }) => ({
        id,
        name,
        hashAlgorithm: hashAlgorithm ?? 'SHA256',
        action,
        result: result ?? '',
      }));

  it.effect.each(ofType('rdfc:RDFC10EvalTest'))('$id $name', (entry) =>
    Effect.gen(function* () {
      const { nquads } = yield* load(entry);
      expect(nquads).toBe(read(entry.result));
    }),
  );

  it.effect.each(ofType('rdfc:RDFC10MapTest'))('$id $name', (entry) =>
    Effect.gen(function* () {
      const { labels } = yield* load(entry);
      const expected = yield* Schema.decodeEffect(IssuedIdentifiers)(read(entry.result));
      expect(Record.fromEntries(labels)).toEqual(expected);
    }),
  );

  it.effect.each(ofType('rdfc:RDFC10NegativeEvalTest'))('$id $name', (entry) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(load(entry));
      expect(error).toMatchObject({ _tag: 'CanonicalizationError', reason: 'WorkLimit' });
    }),
  );
});

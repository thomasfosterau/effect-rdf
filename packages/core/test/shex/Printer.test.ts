import { assert, describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import type * as Schema from 'effect/Schema';
import * as PrefixMap from '@thomasfosterau/effect-rdf/PrefixMap';
import * as ShExC from '../../src/shex/ShExC.ts';
import * as ShExJ from '../../src/shex/ShExJ.ts';
import { canonical, isJsonObject } from './utils/canonical.ts';
import { hasShexTest, readJson, suiteBase } from './utils/suite.ts';

const entries: ReadonlyArray<{ name: string; json: string }> = hasShexTest
  ? readJson('schemas', 'manifest.jsonld')['@graph'][0].entries
  : [];

/**
 * Removes value expressions that are the empty shape `{ }` (ShExC writes
 * these as `.`, which means "no value expression").
 */
const normalise = (value: Schema.Json): Schema.Json => {
  if (globalThis.Array.isArray(value)) return value.map(normalise);
  if (isJsonObject(value)) {
    return Record.fromEntries(
      Array.filterMap(Record.toEntries(value), ([key, item]) =>
        key === 'valueExpr' &&
        isJsonObject(item) &&
        Record.size(item) === 1 &&
        item['type'] === 'Shape'
          ? Result.failVoid
          : Result.succeed([key, normalise(item)] as const),
      ),
    );
  }
  return value;
};

describe.skipIf(!hasShexTest)('ShExC printer round trip (ShExJ → ShExC → ShExJ)', () => {
  entries.forEach((entry) => {
    it.effect(entry.name, () =>
      Effect.gen(function* () {
        const { '@context': _, ...json } = readJson('schemas', entry.json);
        const schema = ShExJ.resolveIris(json, `${suiteBase}schemas/${entry.json}`);
        const text = ShExC.print(schema, {
          prefixes: PrefixMap.make({ xsd: 'http://www.w3.org/2001/XMLSchema#' }),
        });
        const exit = yield* Effect.exit(ShExC.parse(text));
        if (Exit.isFailure(exit)) assert.fail(`${String(exit.cause)}\n${text}`);
        expect(normalise(canonical(exit.value)), text).toEqual(normalise(canonical(schema)));
      }),
    );
  });
});

/**
 * Reads the XMP of every PDF in veraPDF's PDF/A and PDF/UA corpus
 * (`veraPDF-corpus`, its metadata sections; `scripts/fetch-test-suites.sh`).
 * PDF/A forbids a filter on the metadata stream, so `Packet.findAll` finds the
 * packet in the file's bytes. Skipped when the corpus is not present.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import { Packet, PdfA, Xmp } from '../../src/xmp/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const suites = process.env['RDF_TEST_SUITES'] ?? path.resolve(here, '../../../../.test-suites');
const corpus = path.join(suites, 'veraPDF-corpus');
const exists = fs.existsSync(corpus);

const walk = (dir: string): Array<string> =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const joinResult = path.join(dir, entry.name);
    return entry.isDirectory() ? (entry.name === '.git' ? [] : walk(joinResult)) : [joinResult];
  });

const files = exists ? walk(corpus).filter((field) => field.endsWith('.pdf')) : [];
const isPass = (field: string) => /-pass-/.test(path.basename(field));
const passing = files.filter(isPass);
const failing = files.filter((file) => !isPass(file));

/** The last packet of a file: an incremental update appends the newer one. */
const lastPacket = (file: string) =>
  Array.last(Packet.findAll(new Uint8Array(fs.readFileSync(file))));

/** The PDF/A part a corpus section tests (`PDF_A-2b/…`, `Isartor test files/PDFA-1b/…`). */
const sectionPart = (file: string): Option.Option<number> =>
  Option.map(Option.fromNullishOr(/PDF_?A-(\d)/.exec(path.relative(corpus, file))), (match) =>
    Number(match[1]),
  );

const readPacketMetadata = (file: string) => {
  const packet = lastPacket(file);
  assert(Option.isSome(packet), 'no XMP packet');
  return Effect.runSyncExit(Xmp.parseMetadata(packet.value.text));
};

describe.skipIf(!exists)('veraPDF corpus', () => {
  it('has the metadata sections', () => {
    expect(passing.length).toBeGreaterThan(400);
  });

  it.each(passing.map((field) => [path.relative(corpus, field), field] as const))(
    'reads the XMP of %s',
    (_, file) => {
      expect(Exit.isSuccess(readPacketMetadata(file))).toBe(true);
    },
  );

  it.each(
    passing
      .filter((field) => field.includes('identification'))
      .map((field) => [path.relative(corpus, field), field] as const),
  )('reads the PDF/A identification of %s', (_, file) => {
    const exit = readPacketMetadata(file);
    assert(Exit.isSuccess(exit));
    expect(Option.map(PdfA.identification(exit.value), (id) => id.part)).toEqual(sectionPart(file));
  });

  it('fails a malformed packet with an error, never a defect', () => {
    const defects = failing.filter((file) =>
      Option.exists(lastPacket(file), (packet) => {
        const exit = Effect.runSyncExit(Xmp.parseMetadata(packet.text));
        return Exit.isFailure(exit) && Cause.hasDies(exit.cause);
      }),
    );
    expect(defects).toEqual([]);
  });
});

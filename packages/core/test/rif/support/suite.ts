/** The W3C RIF Core test cases, and what they import. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assert } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as Option from 'effect/Option';
import { Dataset } from '@thomasfosterau/effect-rdf';
import { Loader, RifXml } from '@thomasfosterau/effect-rdf/rif';
import { suitesDir } from '../../sparql/support/manifest.ts';
import { parseFile } from '../../sparql/support/rdf.ts';

const coreDir = path.join(suitesDir, 'rif-tests/tests/data/test_suite/Core');
export const exists = fs.existsSync(coreDir);

const isDirectory = (file: string): boolean => fs.statSync(file).isDirectory();

const list = (directory: string): ReadonlyArray<string> =>
  fs.readdirSync(directory).map((name) => path.join(directory, name));

export interface RifTest {
  readonly name: string;
  /** `PositiveEntailmentTest` and so on. */
  readonly type: string;
  readonly files: ReadonlyArray<string>;
}

export const tests: ReadonlyArray<RifTest> = exists
  ? list(coreDir)
      .filter(isDirectory)
      .flatMap((directory) =>
        list(directory)
          .filter(isDirectory)
          .map((test) => ({
            type: path.basename(directory),
            name: path.basename(test),
            files: list(test),
          })),
      )
  : [];

/** The file of a test with this ending, such as `-premise.rif`. */
export const fileOf = (test: RifTest, ending: string): Option.Option<string> =>
  Array.findFirst(test.files, (file) => file.endsWith(ending));

const files = HashMap.fromIterable(
  tests.flatMap((test) => test.files).map((file) => [path.basename(file), file] as const),
);

const NEXT = `\n${' '.repeat(30)}`;

/**
 * Parts of a test that contradict the specification, and what they have to be.
 */
const CORRECTIONS: ReadonlyArray<{
  readonly file: string;
  readonly wrong: string;
  readonly right: string;
  readonly reason: string;
}> = [
  {
    file: 'Builtins_Time-premise.rif',
    wrong: '<Const type="&xs;dayTime">2000-11-02T12:27:00</Const>',
    right: '<Const type="&xs;dateTime">2000-11-02T12:27:00</Const>',
    reason: 'there is no xs:dayTime',
  },
  {
    file: 'Builtins_String-premise.rif',
    wrong: `foobar</Const>${NEXT}<Const type="&xs;integer">3</Const>`,
    right: `foobar</Const>${NEXT}<Const type="&xs;integer">4</Const>`,
    reason: 'func:substring counts from 1, as fn:substring does',
  },
  {
    file: 'Builtins_String-premise.rif',
    wrong: `foobar</Const>${NEXT}<Const type="&xs;integer">0</Const>`,
    right: `foobar</Const>${NEXT}<Const type="&xs;integer">1</Const>`,
    reason: 'the same',
  },
];

/** A test's file, with its mistakes corrected. Each has to be there to correct. */
export const read = (file: string): string => {
  const text = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  return CORRECTIONS.filter((correction) => path.basename(file) === correction.file).reduce(
    (current, { wrong, right }) => {
      assert(current.includes(wrong), `${file} no longer has ${wrong}`);
      return current.replace(wrong, right);
    },
    text,
  );
};

const missing = (iri: string) =>
  Effect.fail(new Loader.RifLoadError({ message: 'Not in the test suite', iri }));

/**
 * Finds documents and graphs by the last part of their IRI, which the tests
 * keep unique. The tests give their graphs without an extension.
 */
export const loader = (
  extra: HashMap.HashMap<string, string> = HashMap.empty(),
): Loader.Loader['Service'] =>
  Loader.Loader.of({
    document: (iri) => {
      const name = path.posix.basename(iri);
      return Option.match(
        Option.orElse(HashMap.get(extra, name), () => HashMap.get(files, name)),
        {
          onNone: () => missing(iri),
          onSome: (file) =>
            RifXml.parse(read(file), { baseIri: pathToFileURL(file).href }).pipe(
              Effect.mapError(({ message }) => new Loader.RifLoadError({ message, iri })),
            ),
        },
      );
    },
    graph: (iri) => {
      const name = path.posix.basename(iri);
      // The Turtle is preferred: some of the RDF/XML has IRIs of its author's disk.
      return Option.match(
        Option.orElse(HashMap.get(files, `${name}.ttl`), () => HashMap.get(files, name)),
        {
          onNone: () => missing(iri),
          onSome: (file) => Effect.sync(() => Dataset.fromIterable(parseFile(file))),
        },
      );
    },
  });

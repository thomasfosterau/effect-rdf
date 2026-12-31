/**
 * The `effect-domain-scaffold` command: reads a Turtle, N-Triples, RDF/XML
 * or JSON-LD ontology and writes `Type.make` code for the chosen classes.
 *
 * ```sh
 * effect-domain-scaffold ontology.ttl --class https://schema.org/Event --out src/domain/Event.ts
 * ```
 *
 * @since 0.1.0
 */
import * as NodeServices from '@effect/platform-node/NodeServices';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Path from 'effect/Path';
import * as Schema from 'effect/Schema';
import { Argument, Command, Flag } from 'effect/cli';
import * as CliErrors from 'effect/cli/CliError';
import type * as Dataset from '@thomasfosterau/effect-rdf/Dataset';
import type * as Serialization from '@thomasfosterau/effect-rdf/Serialization';
import { JsonLd } from '@thomasfosterau/effect-rdf/jsonld';
import { NTriples } from '@thomasfosterau/effect-rdf/ntriples';
import { RdfXml } from '@thomasfosterau/effect-rdf/rdfxml';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';
import * as Scaffold from './Scaffold.ts';

/**
 * A command line usage error, or a file that cannot be read or parsed.
 *
 * @since 0.1.0
 * @category errors
 */
export class CliError extends Schema.TaggedError<CliError, { readonly brand: unique symbol }>()(
  'CliError',
  {
    message: Schema.String,
  },
) {}

const parserFor = (
  extension: string,
): Option.Option<
  (input: string) => Effect.Effect<Serialization.ParseResult, Serialization.RdfParseError>
> =>
  Match.value(extension.toLowerCase()).pipe(
    Match.when('.ttl', () => Option.some((input: string) => Turtle.parse(input))),
    Match.when('.nt', () => Option.some((input: string) => NTriples.parse(input))),
    Match.whenOr('.owl', '.rdf', '.xml', () => Option.some((input: string) => RdfXml.parse(input))),
    Match.whenOr('.jsonld', '.json', () => Option.some((input: string) => JsonLd.parse(input))),
    Match.orElse(() => Option.none()),
  );

/**
 * Reads and parses the ontology at `file`, choosing the syntax by extension:
 * `.ttl`, `.nt`, `.owl` / `.rdf` / `.xml` (RDF/XML) or `.jsonld` / `.json`.
 *
 * @since 0.1.0
 * @category cli
 */
export const load = Effect.fn('effect-rdf-domain/Cli.load')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const parse = yield* Effect.fromOption(parserFor(paths.extname(file))).pipe(
    Effect.mapError(() => new CliError({ message: `Unknown ontology file extension: ${file}` })),
  );
  const text = yield* fs
    .readFileString(file)
    .pipe(
      Effect.mapError(
        (error) => new CliError({ message: `Cannot read ${file}: ${error.message}` }),
      ),
    );
  const { dataset } = yield* parse(text).pipe(
    Effect.mapError((error) => new CliError({ message: `Cannot parse ${file}: ${error.message}` })),
  );

  return dataset satisfies Dataset.Dataset;
});

const config = {
  ontology: Argument.String('ontology').pipe(
    Argument.withDescription('the ontology file: Turtle, N-Triples, RDF/XML (OWL) or JSON-LD'),
  ),
  classes: Flag.String('class').pipe(
    Flag.withDescription('the IRI of a class to scaffold; repeat for more (default: every class)'),
    Flag.atLeast(0),
  ),
  from: Flag.String('from').pipe(
    Flag.withDescription('the module to import effect-domain from'),
    Flag.optional,
  ),
  out: Flag.String('out').pipe(
    Flag.withDescription('the file to write (default: standard output)'),
    Flag.withAlias('o'),
    Flag.optional,
  ),
} as const;

/**
 * The command: parses the ontology, scaffolds the chosen classes and writes
 * the module to `--out` or standard output.
 *
 * @since 0.1.0
 * @category cli
 */
export const command = Command.make('effect-domain-scaffold', config, (flags) =>
  Effect.gen(function* () {
    const paths = yield* Path.Path;
    const dataset = yield* load(flags.ontology);
    const code = yield* Scaffold.scaffold(dataset, {
      classes: flags.classes,
      source: paths.basename(flags.ontology),
      ...Option.match(flags.from, { onNone: () => ({}), onSome: (from) => ({ from }) }),
    }).pipe(Effect.mapError((error) => new CliError({ message: error.message })));
    yield* Option.match(flags.out, {
      onNone: () => Console.log(code.trimEnd()),
      onSome: (out) =>
        FileSystem.FileSystem.pipe(
          Effect.flatMap((fs) => fs.writeFileString(out, code)),
          Effect.mapError(
            (error) => new CliError({ message: `Cannot write ${out}: ${error.message}` }),
          ),
        ),
    });
  }),
).pipe(
  Command.withDescription(
    'Scaffolds effect-domain Type.make code from a Turtle or OWL ontology, once, for the app to own.',
  ),
);

/**
 * Runs the command line program on `argv` (without the node and script
 * paths). `version` is what `--version` prints; a usage error prints the
 * generated help and fails with `effect/cli`'s error.
 *
 * @since 0.1.0
 * @category cli
 */
export const run = (
  argv: ReadonlyArray<string>,
  options?: { readonly version?: string },
): Effect.Effect<void, CliError | CliErrors.CliError> =>
  Command.runWith(command, { version: options?.version ?? 'unknown' })(argv).pipe(
    Effect.provide(NodeServices.layer),
  );

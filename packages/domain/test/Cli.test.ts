/**
 * The `effect-domain-scaffold` command.
 */
import { describe, expect, layer } from '@effect/vitest';
import * as NodeServices from '@effect/platform-node/NodeServices';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import { fileURLToPath } from 'node:url';
import * as Cli from '../src/Cli.ts';

const fixture = fileURLToPath(new URL('fixtures/library.ttl', import.meta.url));

describe('effect-domain-scaffold', () => {
  layer(NodeServices.layer)((it) => {
    it.effect('writes the scaffolded module to --out', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const out = `${yield* fs.makeTempDirectoryScoped()}/Library.ts`;
        yield* Cli.run([
          fixture,
          '--class',
          'https://example.org/library#Agent',
          '--from',
          '#domain',
          '--out',
          out,
        ]);
        const code = yield* fs.readFileString(out);
        expect(code).toContain('from "#domain"');
        expect(code).toContain('export const ontology = Ontology.make([Agent]);');
      }),
    );

    it.effect('reads RDF/XML ontologies', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(
          `${dir}/tiny.owl`,
          `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:owl="http://www.w3.org/2002/07/owl#">
  <owl:Class rdf:about="https://example.org/tiny#Thing"/>
</rdf:RDF>`,
        );
        yield* Cli.run([`${dir}/tiny.owl`, '--out', `${dir}/Tiny.ts`]);
        expect(yield* fs.readFileString(`${dir}/Tiny.ts`)).toContain(
          'export const Thing = Type.make("Thing"',
        );
      }),
    );

    it.effect('fails for an unknown extension or an unknown class', () =>
      Effect.gen(function* () {
        const unknownExtension = yield* Effect.flip(Cli.run(['ontology.xyz']));
        expect(unknownExtension.message).toContain('Unknown ontology file extension');
        const unknownClass = yield* Effect.flip(Cli.run([fixture, '--class', 'urn:x:Nope']));
        expect(unknownClass.message).toContain('urn:x:Nope');
      }),
    );
  });
});

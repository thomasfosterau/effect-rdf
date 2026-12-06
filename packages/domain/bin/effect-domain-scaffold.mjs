#!/usr/bin/env -S node --no-warnings
// Scaffolds effect-domain Type.make code from a Turtle or OWL ontology, from
// the built `dist/` when there is one and the TypeScript sources otherwise.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const built = new URL('../dist/Cli.mjs', import.meta.url);
const source = new URL('../src/Cli.ts', import.meta.url);
const { run } = await import((existsSync(built) ? built : source).href);
const { Cause, Effect, Exit } = await import('effect');
const { version } = createRequire(import.meta.url)('../package.json');

const exit = await Effect.runPromiseExit(run(process.argv.slice(2), { version }));
if (Exit.isFailure(exit)) {
  // A usage error has printed the help already; say what was wrong.
  const { message } = Cause.squash(exit.cause);
  if (message) process.stderr.write(`${message}\n`);
  process.exitCode = 2;
}

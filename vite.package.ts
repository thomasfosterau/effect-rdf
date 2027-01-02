/**
 * The Vite+ config every package shares (tasks, `vp pack`, vitest); each
 * `packages/<name>/vite.config.ts` instantiates it. Development `exports`
 * point at `src/`, so siblings are consumed from source and no task needs a
 * build first.
 */
import * as Record from 'effect/Record';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { defineConfig } from 'vite-plus';
import { pureCalls } from './scripts/pure-calls.ts';

export interface PackageConfigOptions {
  /** Per-test timeout in ms: a conformance suite runs a whole manifest in one test. */
  readonly testTimeout?: number;
  /** Nested subpaths (`src/<name>/*.ts`) built beside the flat `src/*.ts` entries. */
  readonly subpaths?: ReadonlyArray<string>;
  /** Files that are built although nothing imports them: the code of worker threads. */
  readonly workers?: ReadonlyArray<string>;
  /** Extra uncached tasks (benchmarks). */
  readonly tasks?: Readonly<Record<string, { readonly command: string }>>;
}

// Auto tracking minus pnpm's node_modules bookkeeping, with the lockfile back
// so a dependency upgrade still invalidates the cache.
const cacheInputs = [
  { auto: true },
  '!node_modules/**',
  '!coverage/**',
  { pattern: '!node_modules/**', base: 'workspace' as const },
  { pattern: 'pnpm-lock.yaml', base: 'workspace' as const },
];

// The conformance suites are pinned in scripts/test-suites.txt, so the suite
// results depend only on the files below and the suite variables.
const testCache = {
  input: [
    ...cacheInputs,
    { pattern: '!.test-suites/**', base: 'workspace' as const },
    { pattern: 'scripts/test-suites.txt', base: 'workspace' as const },
  ],
  output: [],
  env: ['RDF_TEST_SUITES', 'REQUIRE_SUITES'],
  untrackedEnv: ['NODE_OPTIONS', 'VITEST_MAX_WORKERS'],
};

// The nearest directory with a pnpm-workspace.yaml (configs may be bundled elsewhere).
const findWorkspace = (dir: string): string =>
  fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')) || path.dirname(dir) === dir
    ? dir
    : findWorkspace(path.dirname(dir));

/**
 * Under `REQUIRE_SUITES=1` (CI), a missing conformance suite fails the run
 * instead of skipping its tests.
 */
const requireSuites = (): void => {
  if (process.env['REQUIRE_SUITES'] !== '1') return;
  const workspace = findWorkspace(process.cwd());
  const dir = process.env['RDF_TEST_SUITES'] ?? path.join(workspace, '.test-suites');
  const manifest = fs.readFileSync(path.join(workspace, 'scripts/test-suites.txt'), 'utf8');
  const missing = manifest
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .map((line) => line.trim().split(/\s+/)[0] ?? '')
    .filter((name) => !fs.existsSync(path.join(dir, name, '.git')));
  if (missing.length > 0) {
    throw new Error(
      `Conformance suites missing from ${dir}: ${missing.join(', ')}. Run scripts/fetch-test-suites.sh.`,
    );
  }
};

export const packageConfig = ({
  testTimeout = 60_000,
  subpaths = [],
  workers = [],
  tasks = {},
}: PackageConfigOptions = {}) => {
  const maxWorkers = process.env.VITEST_MAX_WORKERS;
  requireSuites();
  return defineConfig({
    run: {
      tasks: {
        check: {
          command: 'tsc -p tsconfig.json',
          cache: { input: cacheInputs, output: [] },
        },
        build: {
          command: 'vp pack',
          cache: { input: cacheInputs, output: ['dist/**'] },
        },
        'test:unit': {
          command: 'vp test run',
          cache: testCache,
        },
        'test:coverage': {
          command: 'vp test run --coverage',
          cache: false,
        },
        ...Record.map(tasks, ({ command }) => ({ command, cache: false })),
      },
    },
    pack: {
      entry: ['src/*.ts', ...subpaths.map((name) => `src/${name}/*.ts`), ...workers],
      dts: true,
      format: ['esm'],
      sourcemap: true,
      // One file per source module: bundled, `export * as X` becomes an object
      // holding the whole module, which no bundler can drop parts of.
      unbundle: true,
      plugins: [pureCalls()],
    },
    test: {
      include: ['test/**/*.test.ts'],
      testTimeout,
      ...(maxWorkers === undefined ? {} : { maxWorkers: Number(maxWorkers) }),
      coverage: {
        provider: 'istanbul',
        reporter: ['text-summary', 'json-summary', 'json'],
        reportsDirectory: './coverage',
        include: ['src/**/*.ts'],
        exclude: ['**/*.d.ts'],
      },
    },
  });
};

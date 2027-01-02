# Contributing

Read the [README](../README.md) first. Agents should also read [AGENTS.md](../AGENTS.md).

## Workflow

- Branch off `trunk` and open a pull request into `trunk`; never commit to `trunk` directly. Open a draft PR as soon as you start, so others can see the work.
- It is your job to get it green, reviewed and free of conflicts. Rebase onto `origin/trunk` rather than merging `trunk` in; PRs are squash-merged with a conventional prefix (`feat:`, `fix:`, `docs:`, `chore:`) or the package area (`sparql:`, `turtle:`).
- Found something out of scope? File an issue and carry on. Keep issue bodies evergreen: edit the body with context, findings and the chosen fix rather than appending comments.
- Dependabot keeps dependencies current. Update one by hand only when your change needs it or Dependabot can't (see [Dependencies](#dependencies)).

## Toolchain

[Vite+](https://viteplus.dev) (`vp`) manages Node, pnpm and the tools: `vp exec <bin>` instead of `npx`, `vp run <task>` for the tasks in `vite.config.ts`. `vp install` installs dependencies, the git hooks and the `prepare` step that patches the native `tsc` / oxlint with `@effect/tsgo`. The pre-commit hook runs `vp staged` (format and lint the staged files), then `vp run fallow:audit`.

| Command                                        | What it does                                                                                                                                                                                                                              |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `./scripts/fetch-test-suites.sh`               | Checks out the W3C and community conformance suites at the commits `scripts/test-suites.txt` pins, into `.test-suites/` (or `$RDF_TEST_SUITES`); without them the conformance tests skip, unless `REQUIRE_SUITES=1` (as `vp run ci` sets) |
| `vp check`                                     | Format and lint (type-aware, with the Effect presets)                                                                                                                                                                                     |
| `vp run --concurrency-limit 2 check`           | The type gate: the Effect-patched native `tsc` per package                                                                                                                                                                                |
| `vp run --concurrency-limit 2 -r test:unit`    | Unit and conformance tests; `vp test run test/<file>` from a package for one file                                                                                                                                                         |
| `vp run -r build` / `vp run check:dist`        | `vp pack` to `dist/`; no `effect/unstable/*` imports in it                                                                                                                                                                                |
| `vp run bundle:budgets`                        | Checks what each entry costs an app, and that it tree-shakes, against `bundle-budgets.json`; `-- --write` resets the budgets                                                                                                              |
| `vp run ci`                                    | Everything CI runs, in order, stopping at the first failure                                                                                                                                                                               |
| `vp run --filter ./packages/core bench`        | Benchmarks (`bench:turtle`, `bench:sparql`, …); never in CI                                                                                                                                                                               |
| `vp run --filter ./packages/sparql-node bench` | Times the SPARQL server over HTTP, one line per kind of request (`--only optional --people 50000` narrows and scales it); never in CI                                                                                                     |
| `npm run compare` in `comparison/`             | Times the library beside other RDF libraries; see [comparison](../comparison/README.md); never in CI                                                                                                                                      |

The type gate and suites are large; keep them to two packages at a time (`--concurrency-limit 2`), as above.

[Fallow](https://docs.fallow.tools) finds dead code, duplication and complexity. `vp run fallow:audit` (run by the pre-commit hook, after `vp run test:coverage`) fails on findings your change introduces; inherited ones are baselined in `.fallow-baselines/`, re-saved only to shrink. Treat it as guidance, not dogma; CI doesn't run it. Trace before deleting "unused" code: `vp exec fallow dead-code --trace <file>:<export>`.

### Dependencies

Dependabot ([dependabot.yml](../.github/dependabot.yml)) opens every update weekly, on Wednesday morning Melbourne time: the named runtime sets (`effect` and the like) each in one PR, and every other development dependency in the single `toolchain` group. Security updates skip the schedule and open as soon as an advisory lands, one PR each. Vite+ selects Node.js from `.node-version` (`lts/*`, since Dependabot rejects a bare `lts` and then opens no npm updates) and pnpm from `packageManager`; pnpm's own switching is off (`runtimeOnFail` / `pmOnFail`), so one version of each is installed and used. `packageManager` also pins pnpm with the SHA-512 of its `pnpm` npm tarball, and Vite+ fails on a mismatch. From pnpm 12 the executable is in the `@pnpm/exe.*` platform package, which the pin does not cover: Vite+ checks that against the registry's `dist.integrity`. After changing the version, print the new pin with `vp pm view pnpm@<v> dist.integrity | cut -d- -f2 | base64 -d | od -An -v -tx1 | tr -d ' \n'` and write it as `pnpm@<v>+sha512.<hex>`.

Every version lives in the `pnpm-workspace.yaml` catalog; `package.json` files use `catalog:`, `catalog:peers` or `workspace:*`. After editing it, run `vp install` and commit `pnpm-lock.yaml`. Dependabot can't do these, so make them in a PR from a new branch started from its head (never push to a `dependabot/*` branch, which stops it rebasing), and it closes its own PR once yours merges:

- `vite` (an npm alias) equals the `vite-plus` version, and `vitest` / `@vitest/coverage-istanbul` equal vite-plus's vitest.
- `@effect/tsgo`, `@typescript/native` (an npm alias) and vite-plus's oxlint must be a combination the `components` table in `node_modules/@effect/tsgo/dist/effect-tsgo.cjs` supports, or `vp install` fails.
- `catalogs.peers` holds the published peer ranges; raising one is a breaking change.

## Coding guidelines

- **Effect.** Use Effect v4 idioms throughout and prefer Effect's own modules (`Option`, `Array`, `Match`, `Schema`, `Config`, `effect/http`, …) to hand-rolled equivalents; convert existing code where practical. Exceptions: non-Effect APIs (adapt them at the edge) and hot paths (parsers, evaluators, the dataset index) where a measurement shows plain code is needed. Read `node_modules/effect` rather than guessing an API. Non-idiomatic code you can't fix trivially gets an issue listing the sites and the replacement.
- **Exports.** Follow Effect's layout: one PascalCase module per concept, re-exported as a namespace from `index.ts` (`export * as Turtle from './Turtle.ts'`) and importable through its own subpath (`./Turtle`, `./turtle/Turtle`). Format and engine families are lowercase nested subpaths (`./turtle`, `./sparql/sql`) with their own `index.ts`. Private code goes in `internal/`.
- **Errors** are `Schema.TaggedError` classes; services are `Context.Service` classes with `layer`s.
- **Absence is `Option`**: a value that may be missing is `Option<T>`, never `T | undefined` or `T | null`. An options-object member is `readonly x?: T` (no `| undefined`); build the object without the key rather than passing `undefined`. Wire shapes (TermJson, the SPARQL AST, ShExJ, JSON-LD node objects, RDF/JS) keep their native optionals, behind a scoped `effect/prefer-option-over-null` override.
- **TypeScript**: `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`; relative imports carry `.ts`.
- **Lint** findings are fixed, not suppressed. A rule is turned off only in `vite.config.ts`, scoped to the files where it cannot apply, with its reason.
- **Tree shaking.** An app that uses one export must not ship the rest: `vp pack` writes one file per module (`unbundle`), so `export * as X` stays a namespace a bundler can take apart, and `scripts/pure-calls.ts` marks every call a module makes while loading as pure. So a call made for its effect is a statement of its own, never the value of a `const`.
- **Comments.** A file-level comment only when it adds non-obvious context (under 50 words). Doc comments on exports where they help someone reading IntelliSense, with `@since` and `@category`. Inline comments only for what the code can't say: workarounds, performance, non-obvious decisions. Never reference issues, PRs or CI runs; stable links to external specifications are fine.
- **Tests** follow the shared [testing policy](https://github.com/thomasfosterau/create/blob/trunk/docs/testing.md), live in `packages/<name>/test/` (a subpath's in `test/<subpath>/`), import from `vite-plus/test`, and use `@effect/vitest` (`it.effect`) when effectful. Test logic, edge cases and regressions, not what the type system enforces. `test/Fuzz.test.ts` feeds every parser seeded mutations of a valid document and lists the seeds that fail; after changing a parser, run it for longer (`FUZZ_RUNS=20000 vp test run test/Fuzz.test.ts`), and give a bug it finds a test of its own. The conformance suites are the behavioural spec: a skipped test is listed with its reason. The examples in [guide.md](guide.md) and `packages/core/docs/csvw.md` are run by tests; change both together.

## Before you push

Run `vp run ci`. For CI parity start clean: `rm -rf node_modules packages/*/node_modules packages/*/dist && vp install --frozen-lockfile`. Say in the PR body which gates couldn't run.

CI ([ci.yml](../.github/workflows/ci.yml)) runs `vp run ci` on Node `lts`, and `vp run ci:node` (the suites, build and `check:dist`) on `latest`; the dev container builds only when its inputs change. Workflows pin each action to a full commit SHA with its version in a comment (`uses: actions/checkout@<sha> # v7.0.1`); Dependabot updates both. `uvx zizmor --offline .github` audits the workflows.

## Changesets

Every change to a published package's behaviour or its emitted `.d.ts` (doc comments included, as a `patch`) needs a changeset: run `vp exec changeset` and commit the file with the change. Docs, CI and tooling changes need none. While on `0.x`, a breaking change is a `minor`. Never version or publish by hand: the Release workflow runs `vp run release` (`vp run release:dry-run` shows what it would publish); see [PUBLISHING.md](PUBLISHING.md).

All packages version together: `.changeset/config.json` puts every `@thomasfosterau/*` package in one `fixed` group, so each release gives them all the same version. A package marked `private` is left out until it is made public, then joins at the group's version.

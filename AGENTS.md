# AGENTS.md

Read [README.md](README.md) and [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) first; this file adds only what is specific to agents.

- Read the `AGENTS.md` of each package you touch (`packages/<name>/AGENTS.md`): its boundary and invariants.
- You may open pull requests in this repository (GitHub MCP tools or `gh`; with `gh`, pass `-R thomasfosterau/effect-rdf` when the cwd might be another checkout). Say which gates ran and which couldn't.
- Out-of-scope work you notice: file an issue (search for duplicates first) and move on.
- Write idiomatic Effect v4 and read `node_modules/effect` rather than guessing an API. Non-idiomatic code that isn't a trivial fix gets an issue listing the sites and the replacement.

## Pitfalls

- Without `.test-suites/` the conformance tests skip silently, so a green local run then proves only the unit tests; `vp run ci` sets `REQUIRE_SUITES=1`, which fails instead. The suites are pinned in `scripts/test-suites.txt`: an upstream change reaches CI only when a pin moves. In a git worktree, symlink the main checkout's `.test-suites`.
- `vp check` (format + lint) and `vp run check` (the type gate) are different commands; run the type gate and suites with `--concurrency-limit 2`, or a small machine runs out of memory.
- `effect` is a peer, never a dependency: two copies break `Context` / `Layer` / `Schema` identity.
- Publish only through the Release workflow (`vp run release`; there is no publish script). Release-path registry calls go through `vp pm`, never `npm` / `pnpm` directly; rely on `vp pm publish -r` skipping published versions. `release` depends only on the build and offline checks: it runs in the OIDC job.

## Git hooks

- **`VP_GIT_HOOKS=0` is the recommended way to skip Git hooks.** Use it only when a hook fails for a reason unrelated to the changes being made or committed, such as a sandbox or tooling failure. If a hook fails because of those changes, fix the changes and rerun the hook instead of skipping it.

## Tests

Follow the shared [testing policy](https://github.com/thomasfosterau/create/blob/trunk/docs/testing.md): lints and type checks first; unit tests only for what they can't check, and never trivial; integration tests with mocked collaborators before end-to-end tests. Say in the PR which level a new test belongs to.

## Pull requests

- **Write the PR body with the `pr` skill** from Matt Pocock's skills (`mattpocock-skills:pr`), filling in the repository's pull request template where there is one.
- **Size PRs by judgment, not rules.** Fewer PRs are better: each one costs a CI run and can conflict with others, so don't slice a change into many small PRs. But don't hold back work that's ready to merge while a small remaining piece is finished: open it, and follow up. Keep each PR reviewable. An issue or a thread can take one PR or several, and one PR can cover several issues; do what makes sense.
- **Resolve merge conflicts before you hand a PR over.** Rebase onto `origin/trunk` and push; a PR that conflicts with `trunk` isn't finished.
- **Mark the PR ready for review before CI runs.** As soon as the initial implementation is pushed, undraft the PR — do not wait for CI to finish, for reviews, or for the owner to do it.
- **Watch the PR through to merge.** Monitor CI runs and review activity without being prompted. Fix CI failures, resolve merge conflicts, and address review findings yourself. The task is not done until the PR is merged or explicitly closed; do not stop at "opened a draft and waited."
- **Identify yourself as an agent.** End every PR body and issue you open with a footer line: `— Opened by <agent name> (AI agent)`.

## Fallow

- `vp install` links the `fallow` skill into `.claude/skills/fallow` from the installed package (approved under `permissions` in `pnpm-workspace.yaml`). The pre-commit `fallow:audit` gate and the rest of the repository's rules are in [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md).

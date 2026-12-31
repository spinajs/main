# Fail a pull request on a breaking API change

A renamed DTO property or a newly required query parameter breaks every client already deployed. Build the manifest of the target branch and of the pull request, compare them with `spinajs manifest:diff`, and fail the check when a change can break a client. The report goes into the pull request, so the reviewer sees which routes changed and why each change counts as breaking.

## When to use

- Mobile apps, partner integrations or other services call the API and do not update with the server.
- Reviewers should see contract changes (routes, schemas, permissions, migrations, socket commands) without reading every file.
- A change that widens access (a removed guard, anonymous callers let in) should stop the pipeline.

## What you need

- Packages: `@spinajs/cli` and `@spinajs/compiler` (dev dependencies); `@spinajs/authz-verify` only to compare authorization policies cell by cell
- Both sides build with `spinajs build`: compile, then build the manifest from the app's folder ([Build a manifest and boot from it](01-build-and-boot-from-a-manifest.md))

## Steps

1. Try it locally. Build the manifest of the base in a second worktree, then the one of your branch, under the same `APP_ENV`:

```bash
git worktree add ../shop-base origin/main
(cd ../shop-base && npm ci && npm run build && APP_ENV=prod npx spinajs build --out "$PWD/../base.manifest.json")
npm run build && APP_ENV=prod npx spinajs build --out ../head.manifest.json
npx spinajs manifest:diff ../base.manifest.json ../head.manifest.json --out diff.md
```

2. Read the report. It starts with a verdict and the short hashes, then one table per section that changed:

```md
## Manifest diff

Result: **BREAKING** (1 breaking of 2 changes)

`2aa41def89c2` -> `9c04be7a51f3`

### routes

| Change | Id | Breaking | Detail |
| --- | --- | --- | --- |
| changed | `GET /orders/:id` | yes | response.total property removed |
| added | `GET /orders/:id/items` | no |  |
```

A change is breaking when a client written against the base can fail against the head. The direction counts: removing a property breaks a response but not a request, and making a property required breaks a request but not a response. The full rules are in [What is breaking](../diff-and-ci.md#what-is-breaking).

3. Pick the gate. `--fail-on breaking` exits with `1` on a breaking change. `--fail-on widening` also fails when protection got looser, such as wider access ([Exit codes](../diff-and-ci.md#exit-codes) lists every case). Without `--fail-on` the exit code is `0` whatever the diff holds.

4. Add the job to the pipeline. This GitHub Actions workflow builds both sides, writes the report to the job summary and fails on a breaking change. Adapt the build commands and `APP_ENV` to your app:

```yaml
name: manifest-diff
on:
  pull_request:

permissions:
  contents: read

jobs:
  diff:
    runs-on: ubuntu-latest
    env:
      APP_ENV: prod
    steps:
      - uses: actions/checkout@v4
        with: { path: head }
      - uses: actions/checkout@v4
        with: { ref: "${{ github.event.pull_request.base.sha }}", path: base }
      - uses: actions/setup-node@v4
        with: { node-version: 22.x }
      - name: build both manifests
        run: |
          for side in base head; do
            (cd "$side" && npm ci && npm run build && npx spinajs build --out "$GITHUB_WORKSPACE/$side.manifest.json")
          done
      - name: diff
        working-directory: head
        run: |
          set +e
          npx spinajs manifest:diff "$GITHUB_WORKSPACE/base.manifest.json" "$GITHUB_WORKSPACE/head.manifest.json" --fail-on breaking --out "$GITHUB_WORKSPACE/diff.md"
          code=$?
          set -e
          if [ -f "$GITHUB_WORKSPACE/diff.md" ]; then cat "$GITHUB_WORKSPACE/diff.md" >> "$GITHUB_STEP_SUMMARY"; fi
          if [ "$code" -eq 1 ]; then echo "::warning::breaking API change, see the job summary"; fi
          exit "$code"
```

5. For a bot or a dashboard, write JSON instead: `--format json --out diff.json` gives `{ "base", "head", "changes": [...], "breaking" }`, each change with `section`, `kind`, `id`, `breaking` and `detail`. `widening`, `authz` and `warnings` are there when they apply ([Output](../diff-and-ci.md#output)).

## How it works

- `manifest:diff` reads and validates both files with `readManifest`, then calls `diffManifest`. Before comparing it cuts each manifest down to what the runtime loads (`publishedManifest`): entries with `mountedBy` are left out.
- Routes are matched by `METHOD fullPath`, schemas are compared structurally through `$ref`, `allOf` and unions, and each section has its own rule for what is breaking (`routes`, `permissions`, `config`, `migrations`, `models`, `workflows`, `tenancy` and more).
- `--fail-on breaking` fails on a breaking change; `--fail-on widening` adds the widenings listed under [Exit codes](../diff-and-ci.md#exit-codes). A report that cannot be produced (an unreadable manifest) exits with `255` and writes no file, so the step above tells "breaking" (1) from "failed" (any other code).

See [Manifest diff and CI](../diff-and-ci.md).

## Variations

- **Comment on the pull request.** Upload `diff.md` as an artifact and post it from a second job that holds `pull-requests: write` and checks out nothing, so code from the pull request never runs with a write token ([The PR comment workflow](../diff-and-ci.md#the-pr-comment-workflow)).
- **Report only, never block.** Drop `--fail-on` and keep the summary: the diff becomes a review aid.
- **Compare policies cell by cell.** When both manifests carry a policy IR (`spinajs authz:compile`, then `spinajs build`) and `@spinajs/authz-verify` is installed, the report adds an `authz permissions` table with a counterexample for each permission a holder gained ([Authz permissions](../diff-and-ci.md#authz-permissions)).
- **Your own rule.** Gate only the public part of the API, or fail on one section, with `diffManifest` in a script ([Write your own checks over the manifest](06-write-your-own-manifest-checks.md)).

## Pitfalls

- **Different settings on the two sides.** Build both with the same `APP_ENV`, `--app`, `--apppath` and `--config-path`. A different `APP_ENV` changes the hash, and different `system.dirs` change what the manifest lists.
- **Different compilers.** When base and head record different `compilerVersion` values, the report carries a warning: part of the difference may come from the compiler. Upgrade the compiler in its own pull request.
- **A route served only by a registration.** It is left out of the diff, so moving such a class out of `system.dirs` shows as a breaking removal ([The app's own classes](../05-the-apps-own-classes.md)).
- **Reading stdout.** The bin also logs to stdout. Always write the report with `--out`.
- **Weak types hide changes.** A type the build derives as `{}` (`any`, a function) hides every change behind it; `spinajs build` reports them as `SCH001` and `SCH002`.

## See also

- [Manifest diff and CI](../diff-and-ci.md)
- [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md)
- [Ship a container image that boots from the manifest](04-ship-a-container-image.md)
- [Command reference: manifest:diff](../../cli/08-command-reference.md#manifestdiff)

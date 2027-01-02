# Sources, tools and areas

What the writer of a reviewer file needs to know about this repository. Reviewers do not read this file.

- Base branch: `v4`
- Source of the code under review: `packages/*/src/**`

## Feature sources

For each package of an area:

- `src/index.ts` and the other entry points in `package.json` `exports`;
- every page in `docs/<package>/`, with its "Decorators", "Exports" and "Services and extension points";
- `packages/<name>/CLAUDE.md`, when it exists;
- the `using-*` and `shared-helpers` skills in `.claude/skills/`;
- configuration in `src/schemas/` and `src/config/`; commands in `src/cli/`; migrations in `src/migrations/`.

## Rule sources

The first one wins:

1. "Owner decisions" below;
2. the root `CLAUDE.md`, above all "Use what the framework has", "Simplicity", "Architecture" and "Never";
3. the skills in `.claude/skills/`, section "Rules";
4. `packages/<name>/CLAUDE.md`, sections "Invariants" and "Where a change reaches further";
5. `docs/<package>/`, sections "Important behaviour", "Best practices" and "Patterns and antipatterns";
6. a test that pins the behaviour.

## Tools

Read them on `origin/v4`, not in the local checkout:

- `eslint.config.mjs` and one file per rule in `scripts/lint-rules/`. In files listed in `oldBreaks` ESLint only warns;
  `scripts/__tests__/lint-rules.test.mjs` fails when such a file gets more breaks than listed.
- `packages/eslint-plugin-authz`, `packages/eslint-plugin-orm`.
- `scripts/package-layers.cjs`: which package may import which, checked by `npm run deps`.
- `scripts/__tests__/`: some tests check the whole repository, such as `template-files`, `released-up-is-frozen` and
  `command-files-load-no-model`.
- The jobs that `gate` needs in `.github/workflows/build.yml`. `npm run knip` only warns.

## Search

When `graphify-out/graph.json` exists, run `graphify query "<question>"` before a text search or before reading source files.

## Areas

Once the file of an area exists, its front matter says what it covers. Keep only the file name in this table then.

| File | Covers |
| --- | --- |
| `architecture.md` | the whole PR, every package |
| `log.md` | `log`, `log-common`, `log-otlp`, `log-source-graphana-loki`, `internal-logger` |
| `di.md` | `di`, `reflection`; injection, lifecycle and hardwired classes in any package |
| `orm.md` | `orm`, `orm-sql`, the engine drivers, `orm-cli`, `orm-http`, `orm-api`, `orm-history`, `orm-threading`, `orm-conformance`; models and migrations in any package |
| `configuration.md` | `configuration`, `configuration-*` |
| `fs.md` | `fs`, `fs-*`, `upload` |
| `http.md` | `http`, `http-*`, `validation`, `session-provider-*`; controllers in any package |
| `cli.md` | `cli`, `create-spinajs`; commands in any package |
| `bootstrap.md` | bootstrapper classes and application startup in any package |
| `queue.md` | `queue`, `queue-*`; jobs and events in any package |
| `util.md` | `util`, `exceptions`; local copies of helpers in any package |
| `hooks-events.md` | `hooks`, `message-bus`; container events in any package |
| `metrics.md` | `metrics`, `telemetry`, `telemetry-*`, `tracing` |
| `templates.md` | `templates`, `templates-*`, `template-mjml` |

Without an area of their own: `authn*`, `authz*`, `cache*`, `tenancy*`, `workflow*`, `scheduler*`, `email*`, `intl*` and the other
packages. The areas above still check them where they use these features.

## Owner decisions

| Date | Decision | Area |
| --- | --- | --- |
| 2027-01-02 | When a package offers several ways to do a job, the reviewer file lists them all with the context in which each fits, and the reviewer judges the fit | all areas |

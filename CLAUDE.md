## Use what the framework has

The main rule. Before you use or write a function, service, decorator or helper, find out whether SpinaJS already has it,
and read how it is meant to be used. Do not work from memory or copy the code next to it. Search in this order:

1. `graphify query "<what it does>"`.
2. The skill for the topic, from the list in "Package guides". Its rules are binding.
3. `docs/<package>/`: the README, the page on the topic, and `recipes/`.
4. `packages/<name>/CLAUDE.md` of the package that owns it, when it exists. Required before you edit that package.

Then: it fits, so use it as documented. It almost fits, so extend it where it lives. Nothing fits, so write it, and say in
the PR body what you searched for and why the closest match does not work.

## Simplicity

Take the simplest solution that covers the real case.

- Before you plan or write anything, name who hits the problem today with ordinary data: the file and line, config key
  or caller. Put it in the plan and in the PR body. Nobody hits it: build nothing. A refactoring names the broken rule or
  the duplicate it removes instead.
- An audit finding is not a case by itself, nor is a failure that only a constructed input shows.
- A rare edge case becomes a documented limit, not a new code path.
- Stop and look for a simpler design when a fix needs module-level mutable state, mode flags, an extra pass over the
  same data or a new wrapper layer. If it still needs one, say in the PR body which simpler option was tried and why
  it fails.
- A fix that grows past about 100 lines of `src/` goes back to its design. A refactoring removes more lines of `src/`
  than it adds, or the PR body says why not.
- Reviewers answer "who hits this today, what can be deleted, is there a simpler way?" before they check correctness. No
  answer to the first: the verdict is drop, also when a plan names the change. Passing tests do not justify the code.
- One class, one job. One bus, throttle, cache, transport, connection or retry for all packages: a feature package uses
  it and adds no contract of its own over it. Two packages have their own: propose one shared abstraction with a design.
- Audits and reviews report every break of the main rule or of a skill's rules as a finding, also when nothing fails.
  "A matter of taste" and "the reason is in a comment" do not reject one. The owner decides.

## Pull request size

One PR has at most 500 to 1000 changed lines of code, tests included: aim for 500, never pass 1000. Split a larger
change into stacked PRs. Lockfiles, generated files and pure moves do not count; name them in the PR body. The limit is
not a target: a small fix stays small.

## Package guides

To edit a package, read its own `CLAUDE.md`; when it has none, its `docs/<package>/`. To use a feature from another
package, read the skill first. These are all of them, in `.claude/skills/`:

- `using-di`: a replaceable service, plugin list, choice by name, instance per scope, startup or shutdown work, or before
  writing a registry, factory map, module-level state or a function that calls `DI.get()`.
- `shared-helpers`: a small helper (type guard, string, array, object, date, crypto, async, error), or a local copy to
  replace with a shared one.
- `using-configuration`: a class that reads a config value (`@Config`, no wrapper), configuration keys, defaults, a schema,
  secrets, an implementation chosen by config.
- `using-log`: a class that logs (`@Logger`, no wrapper), a log target or filter, log context, measuring time.
- `using-telemetry`: a metric, a readiness check, a trace span or trace id, a guarded ops route.
- `using-http`: a controller, route argument, validation of a request, policy, middleware, reply, error mapping, upload.
- `using-orm`: models, migrations, relations, builder methods, query filters, transactions, SQL that differs per engine.
- `using-cache`: a value, query result or reply kept for later, its keys and tags, a change that other processes must hear.
- `using-queue`: background work, events, jobs, retries, schedules, a message sent with a transaction.
- `using-authz`: a permission, role, policy, `@Access`, a list of allowed rows, an admin command, sharing, a protected job or
  file.
- `using-testing`: any test: booting a container or server, fakes, a test database, a request, a manifest.
- `refactoring`: a change of structure in one or more packages, and the briefs for agents that build or review it.
- `update-docs`: pages in `docs/<package>/`, new or after a code change.
- `release-docs`: the docs before a minor or major release.

## Briefs for other agents

Name the sections, do not copy them: the agent reads them here before it starts. Copy only for a tool that cannot read
the repository. To write, plan or review code: "Use what the framework has", "Simplicity" and the skills of the topic. To
write or run tests: also "Tests", with the exact command for one file of that package.

## Commands

- Build one package, from the root: `node node_modules/typescript-7/lib/tsc.js -b packages/<name>/tsconfig.build.json`.
  Not `npx tsc` (5.9).
- Lint, from the root: `npm run lint -- packages/<name>`. New files must have zero errors.
- After a new import: `npm run deps`. After changing exports: `npm run check:packages`.

## Tests

Run the smallest test that covers the change; CI runs the package suites on every PR.

- One file, from `packages/<name>`:
  `npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.
  Without `--no-config` most packages run the whole suite, because `.mocharc.json` has a `spec` glob. A package's own
  `CLAUDE.md` wins when it gives another command.
- While editing: one test or one file. After a failure: only that test until it passes, then its file.
- Before the commit: the suite of the changed package, once. A dependent package only when it uses something the change
  altered or removed.
- Tests load sibling packages from compiled `lib/`: rebuild a changed dependency first.
- A test that fails only in the whole suite (`http` and `queue` do this) is run alone before you look for the cause.
- Integration and end-to-end tests: only when the change touches what they cover.
- Repository-wide build, lint, `deps`, `knip` and `check:packages`: once, on the last branch of a stack. A branch that adds a
  package, changes exports or changes shared config runs the ones that read those files itself.
- Do not repeat a suite that passed when later edits cannot change its result.
- Report what passed, what failed and what was not run.

## Always

- Add a changeset when `packages/*/src` changes. All packages share one version.
- Check DI lifecycle and configuration functions before adding public API.
- Read `docs-platform/site/CLAUDE.md` before changing the docs site: a page, block or style.
- A change that makes a line in a `CLAUDE.md`, skill, docs page or unreleased changeset false corrects it in the same PR.
- No ids of plans, reports or findings in code, comments, test titles, changesets or PR texts. Write the reason itself.

## Architecture

- `@spinajs/orm` holds abstractions only; feature logic lives in the feature package.
- Builders hold state, compilers hold dialect SQL, engine operations live on `OrmDriver`.
- Feature packages contain no dialect checks or catalog SQL.
- Configuration packages know nothing about tenants.
- Opt-in model methods appear only on models that opted in.
- Per-object state is a typed property, not a helper function or symbol.

## Ask first

- New package or production dependency, also between two `@spinajs` packages.
- Change to an entry point in `scripts/api-snapshot.json`; CI, release or shared lint/tsconfig changes.

## Never

- Merge, publish, tag or trigger a release.
- Commit plans, `.superpowers/` or `graphify-out/`.
- Add `eslint-disable`, or entries to `eslint-suppressions.json` or the dependency baseline.
- Bypass strict types with cast helpers.
- Work around a call that a hook, a permission or a check refused, with another tool, script or agent. Report it.
- Credit an AI tool in a commit, PR, changeset or release note.
- Run `test:integration` of orm-mysql, orm-postgres or queue-stomp-transport on shared containers: it restarts them.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and name this section in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- graphify-out/ is local only and git-ignored: never commit it. Build it with `graphify update .` (AST-only, no API cost) when it is missing, and rerun that after modifying code. The `.githooks/pre-push` hook also rebuilds it in the background on every push.

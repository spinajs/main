# Tooling

**Tools around the framework. Open source, installed with npm.**

The tools around the framework: they create an app, build and check it, generate clients and documents from it, lint it and test it. Each one is a package under the MIT license. Install the ones you use.

```sh
npm install --save-dev @spinajs/cli @spinajs/compiler
```

This gives you `spinajs build` and `spinajs doctor`. An app that `npm create spinajs` writes has both packages, and `@spinajs/testing`. For any other tool except `create-spinajs`, first install the packages listed with it.

> [!NOTE]
> Most of these packages are first published with SpinaJS 4.0.0, `create-spinajs` and `@spinajs/compiler` among them. Until that release is on npm, installing them ends with a 404 error. The others install 3.x, whose `spinajs` has no `build` or `doctor`.

## Start and upgrade

| Tool | What you get | Command | Packages |
| --- | --- | --- | --- |
| [`create-spinajs`](create-spinajs/README.md) | A new app from a template, with a build, checks and tests that run | `npm create spinajs@latest my-app` | `create-spinajs` |
| [Codemods](codemods/README.md) | The list of 3.x files to change, once the 4.x packages are installed; without `--dry-run` they are rewritten, with a `TODO(spinajs-4)` comment where you must decide | `npx spinajs upgrade --to 4 --dry-run` | `codemods`, `cli` |

## Build and check

| Tool | What you get | Command | Packages |
| --- | --- | --- | --- |
| [`spinajs` CLI](cli/README.md) | One command line for the framework, the packages you install and the commands you write | `npx spinajs --help` | `cli` |
| [Compiler](compiler/README.md) | `app.manifest.json`, the list of routes, schemas and classes the app boots from, made without running your code | `npx spinajs build` | `compiler`, `cli` |
| [Doctor](compiler/doctor.md) | Wiring mistakes found before the app runs: a missing registration, a duplicate route, a route with no access rule | `npx spinajs doctor` | `compiler`, `cli` |
| [Diagnostic codes](compiler/diagnostics/README.md) | A page for each code that the build and doctor print: what it means, an example and the fix | `npx spinajs doctor --format json` | `compiler` |
| [Manifest diff](manifest/diff-and-ci.md) | The changes between two builds that can break a client of your API | `npx spinajs manifest:diff base.manifest.json app.manifest.json` | `cli` |
| [Migrations](orm-cli/README.md) | Migrations applied, rolled back, reported, scaffolded, or written from the difference between models and database | `npx spinajs migrate-status` | `orm-cli` |
| [Authorization assertions](authz-verify/README.md) | Rules about your permissions checked against the policy, such as "the public never updates anything" | `npx spinajs authz:verify` | `authz-verify`, `cli` |

## Generators

All but Swagger UI read `app.manifest.json`, so run `npx spinajs build` first.

| Tool | What you get | Command | Packages |
| --- | --- | --- | --- |
| [Typed client](client/README.md) | A typed HTTP client and the socket contracts of the app | `npx spinajs generate:client` | `client`, `cli` |
| [OpenAPI](openapi/README.md) | An OpenAPI 3.1 document of the routes | `npx spinajs generate:openapi` | `openapi`, `cli` |
| [AsyncAPI](asyncapi/README.md) | An AsyncAPI 3.0 document of the socket commands and events, queue messages and workflow signals | `npx spinajs generate:asyncapi` | `asyncapi`, `cli` |
| [Config types](cli/README.md#generating-typed-config-paths) | Typed paths for `Configuration.get()` and `@Config()` | `npx spinajs generate:config-types` | `compiler`, `cli` |
| [Swagger UI](http-swagger/README.md) | An OpenAPI document and Swagger UI that the running app serves at `/docs/`; run `npx spinajs build` again after the install | `npm install @spinajs/http-swagger` | `http-swagger` |

## Lint and test

The two ESLint plugins need ESLint, a parser and a config file; the page of each plugin has the setup. The SQL rule reads `app.manifest.json`, so run `npx spinajs build` first.

| Tool | What you get | Command | Packages |
| --- | --- | --- | --- |
| [Access rules for ESLint](eslint-plugin-authz/README.md) | A report in your editor for a query, route, socket handler or queue job with no access decision | `npx eslint src` | `eslint-plugin-authz` |
| [SQL rule for ESLint](eslint-plugin-orm/README.md) | `sql` templates checked against your models, with the row type filled in; dynamic SQL is skipped | `npx eslint --fix src` | `eslint-plugin-orm` |
| [Test app](testing/README.md) | The app booted for one test or suite, and the container put back after it | `npm install --save-dev @spinajs/testing` | `testing` |
| [Test databases](testing-orm/README.md) | A fresh PostgreSQL schema for each test, inside the test process, and model factories | `npm install --save-dev @spinajs/testing-orm` | `testing-orm` |
| [Sign-in test kit](authn-testing/README.md) | In-memory fakes to log a test user in, and suites that check your own strategies and stores | `npm install --save-dev @spinajs/authn-testing` | `authn-testing` |
| [Permission test kit](authz-testing/README.md) | Test principals and fake models, and suites that check your own models and adapters | `npm install --save-dev @spinajs/authz-testing` | `authz-testing` |

## Docs for agents

| Tool | What you get | Command | Packages |
| --- | --- | --- | --- |
| [Docs MCP server](ai-agents.md#mcp-server) | These docs, at the version of your app, for Claude Code, VS Code and Cursor; it works offline and needs Node.js 22.23.4 or later | `npm install --save-dev @spinajs/docs-mcp` | `docs-mcp` |

## In CI

**Catch it in the pull request.**

This workflow is for an app that `npm create spinajs` writes. On each pull request it compiles the app, builds the manifest, checks the wiring and runs the tests:

```yaml title=".github/workflows/ci.yml"
name: ci
on:
  pull_request:

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22.x
          cache: npm
      - run: npm ci
      - run: npm run build
      - run: npx spinajs doctor --format github --fail-on warning
      - run: npm test
```

- `npm run build` runs `tsc` and `spinajs build --fail-on-warning`. If the build script of your app only compiles, add `npx spinajs build --fail-on-warning` after it.
- `spinajs doctor` prints findings as GitHub annotations. It fails on an error, and with `--fail-on warning` also on a warning of the app.
- With `--db postgres` or `--db mysql`, the tests use the database that `.env` names, and `.env` is not in git. Add a service container to the job, and set `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` and `DB_NAME` for `npm test`.

`npm test` builds the manifest again. To ship the manifest from this job, build it once more after the tests, with the `APP_ENV` of the deployment on that step only:

```yaml
- run: npx spinajs build --fail-on-warning
  env:
    APP_ENV: production
```

Add a step after `npm run build` for each other tool you use:

| Step | Needs | Fails when |
| --- | --- | --- |
| `npx eslint src` | the setup on the page of the plugin | A rule set to `error` reports something |
| `npx spinajs generate:client --check` | `@spinajs/client` | The client you committed is out of date |
| `npx spinajs authz:compile --check` | `@spinajs/authz-orm` and a migrated database | The `authz.ir.json` you committed no longer matches the models |
| `npx spinajs authz:verify --format github` | `@spinajs/authz-verify` and the committed `authz.ir.json` | An authorization assertion does not hold |

A report of breaking API changes needs the manifest of the base branch too. [Manifest diff and CI](manifest/diff-and-ci.md#adopting-it-in-your-app) has a workflow for it.

## Related

- [Command reference](cli/08-command-reference.md): every option and exit code of the commands in `@spinajs/cli`.
- [Commands of other packages](cli/09-commands-of-other-packages.md): what the packages you install add to `spinajs`.
- [Test the app](recipes/10-test-the-app.md): one test of each kind.

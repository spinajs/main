# Tooling

The tools around the framework: they create an app, build and check it, generate clients and documents from it, lint it and test it. Each one is a package under the MIT license. Install the ones you use.

```sh
npm install --save-dev @spinajs/cli @spinajs/compiler
```

This gives you `spinajs build` and `spinajs doctor`. A command that needs another package stops and names it. An app that `npm create spinajs` writes has both, and `@spinajs/testing`.

> [!NOTE]
> Most of these packages are first published with SpinaJS 4.0.0, `create-spinajs` and `@spinajs/compiler` among them. Until that release is on npm, installing them ends with a 404 error.

## Start and upgrade

| Tool | What you get | Command | Packages |
| --- | --- | --- | --- |
| [`create-spinajs`](create-spinajs/README.md) | A new app from a template, with a build, checks and tests that run | `npm create spinajs@latest my-app` | `create-spinajs` |
| [Codemods](codemods/README.md) | Your 3.x source rewritten for 4.x, with a `TODO(spinajs-4)` comment where you must decide | `npx spinajs upgrade --to 4 --dry-run` | `codemods`, `cli` |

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
| [Swagger UI](http-swagger/README.md) | An OpenAPI document and Swagger UI that the running app serves at `/docs/` | `npm install @spinajs/http-swagger` | `http-swagger` |

## Lint and test

| Tool | What you get | Command | Packages |
| --- | --- | --- | --- |
| [Access rules for ESLint](eslint-plugin-authz/README.md) | A report in your editor for a query, route, socket handler or queue job with no access decision | `npx eslint src` | `eslint-plugin-authz` |
| [SQL rule for ESLint](eslint-plugin-orm/README.md) | `sql` templates checked against your models, and the row type of each query written for you | `npx eslint --fix src` | `eslint-plugin-orm` |
| [Test app](testing/README.md) | The app booted for one test or suite, and the container put back after it | `npm install --save-dev @spinajs/testing` | `testing` |
| [Test databases](testing-orm/README.md) | A fresh PostgreSQL schema for each test, inside the test process, and model factories | `npm install --save-dev @spinajs/testing-orm` | `testing-orm` |
| [Sign-in test kit](authn-testing/README.md) | In-memory fakes to log a test user in, and suites that check your own strategies and stores | `npm install --save-dev @spinajs/authn-testing` | `authn-testing` |
| [Permission test kit](authz-testing/README.md) | Test principals and fake models, and suites that check your own models and adapters | `npm install --save-dev @spinajs/authz-testing` | `authz-testing` |

## Docs for agents

| Tool | What you get | Command | Packages |
| --- | --- | --- | --- |
| [Docs MCP server](ai-agents.md#mcp-server) | These docs, at the version of your app, for Claude Code, VS Code and Cursor; it works offline | `npx spinajs-docs-mcp --print-config` | `docs-mcp` |

## In CI

This workflow compiles the app, builds the manifest, checks the wiring and runs the tests on each pull request:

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
      - run: npx spinajs build --fail-on-warning
      - run: npx spinajs doctor --format github
      - run: npm test
```

- `spinajs build` fails on an error, and with `--fail-on-warning` also on a warning of the app. In an app that `npm create spinajs` writes, `npm run build` already runs it: leave the separate step out.
- `spinajs doctor` fails on an error. The `github` format shows each finding on the changed files of the pull request.
- To ship the manifest of this job, build it with the `APP_ENV` of the deployment. See [From build to a running app](build-to-running-app.md#ci).

Add a step after `spinajs build` for each other tool you use:

| Step | Fails when |
| --- | --- |
| `npx eslint src` | A rule set to `error` reports something |
| `npx spinajs generate:client --check` | The client you committed is out of date |
| `npx spinajs authz:compile --check` | The `authz.ir.json` you committed no longer matches the models |
| `npx spinajs authz:verify --format github` | An authorization assertion does not hold |

A report of breaking API changes needs the manifest of the base branch too. [Manifest diff and CI](manifest/diff-and-ci.md#adopting-it-in-your-app) has a workflow for it.

## Related

- [Command reference](cli/08-command-reference.md): every option and exit code of the commands in `@spinajs/cli`.
- [Commands of other packages](cli/09-commands-of-other-packages.md): what the packages you install add to `spinajs`.
- [Test the app](recipes/10-test-the-app.md): one test of each kind.

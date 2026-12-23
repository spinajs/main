# `@spinajs/compiler`

Build-time analyser of a SpinaJS app. It reads the TypeScript source, finds what the framework would otherwise discover at run time (services, routes, models, commands and more), and writes it to a manifest. The same package holds the rules of `spinajs doctor`, which reads the manifest and reports mistakes. It never runs your code and never starts the DI container.

Use it to start an app without scanning directories, to generate OpenAPI documents and typed clients, and to fail a pull request on a wiring mistake.

## Install

```sh
npm install --save-dev @spinajs/compiler
```

The commands are part of `@spinajs/cli`:

```sh
spinajs build     # writes app.manifest.json
spinajs doctor    # checks it
```

Start with [Find and fix wiring mistakes with spinajs doctor](recipes/01-fix-doctor-findings.md).

## Features

| Page | Content |
| --- | --- |
| [spinajs doctor](doctor.md) | The rules, silencing a finding, output formats, exit code |
| [Diagnostic codes](diagnostics/README.md) | One page per code of `spinajs build` and `spinajs doctor`: meaning, example, fix |
| [Recipes](recipes/README.md) | Step-by-step guides |

What the build records:

| Page | Content |
| --- | --- |
| [Extracted sections](02-extracted-sections.md) | Which declarations fill which section of the manifest |
| [Route wire format](03-route-wire-format.md) | Paths, and how a client sends each argument |
| [Runtime types](04-runtime-types.md) | The type references that replace decorator metadata |
| [Schema derivation](05-schema-derivation.md) | JSON Schemas from TypeScript types |

What the checks cover:

| Page | Content |
| --- | --- |
| [SQL rules](10-sql-rules.md) | `sql` templates checked against the models |
| [Tenancy rules](11-tenancy-rules.md) | Code that leaves the tenant scope |
| [Cache rules](12-cache-rules.md) | Cache declarations that do nothing, leak or throw |
| [Authz flow findings](authz-flow.md) | Reads and writes that skip `.accessible()`, followed through calls |
| [N+1 diagnostics](n-plus-one.md) | Queries and relation reads in loops |

APIs, for scripts and packages:

| Page | Content |
| --- | --- |
| [Build API](01-build-api.md) | `buildAppManifest`, `analyzePackage`, the fragment a package ships |
| [Doctor API](09-doctor-api.md) | Running the rules, writing one, formatting findings |
| [Compiler plugins](06-compiler-plugins.md) | Extending the build and the doctor from a package |
| [Declaration markers](markers.md) | JSDoc tags that tell the compiler what a declaration is |
| [SQL analysis](07-sql-analysis.md) | `@spinajs/compiler/sql`: checking one query |
| [Config types](08-config-types.md) | Typed configuration paths from the schemas |

## `analyzePackage`

Turns one package into a manifest fragment. See [Analyse one package](01-build-api.md#analyse-one-package).

### Determinism

The same sources always give the same output. See [Determinism](01-build-api.md#determinism).

## `buildAppManifest`

Analyses the app, merges the fragments of its dependencies and writes `app.manifest.json`. See [Build an application](01-build-api.md#build-an-application).

## The fragment contract

A package ships its fragment and names it in `package.json` as `spinajs.manifest`. See [The fragment contract](01-build-api.md#the-fragment-contract).

## What is extracted

See [Extracted sections](02-extracted-sections.md).

### Conditions

How a conditional registration is recorded: see [Conditions](02-extracted-sections.md#conditions).

### Route paths and wire format

See [Route wire format](03-route-wire-format.md).

### Runtime types

See [Runtime types](04-runtime-types.md).

## Schema derivation

See [Schema derivation](05-schema-derivation.md).

## Diagnostics

Every diagnostic has a `code`, a `severity` (`error`, `warning` or `info`), a `message` and, when it points at code, a `source`. [Diagnostic codes](diagnostics/README.md) lists them all.

## TypeScript version

The compiler uses the TypeScript of `@spinajs/compiler-api`, pinned to `~5.9.0`, not the application's. An app can build with TypeScript 7 while the compiler reads the same sources with 5.9.

## Related pages

- [`@spinajs/manifest`](../manifest/README.md): the types, the JSON Schema and the run-time side of the manifest
- [`@spinajs/compiler-api`](../compiler-api/README.md): the contract of compiler plugins
- [`spinajs build`](../cli/README.md#build)

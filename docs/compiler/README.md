# `@spinajs/compiler`

Reads the TypeScript source of a SpinaJS app and writes what the framework would otherwise find at run time (services, routes, models, commands and more) to a manifest. The app can start from it without scanning directories, and `spinajs doctor` checks it for wiring mistakes.

## Install

```sh
npm install --save-dev @spinajs/compiler
```

The commands `spinajs build` and `spinajs doctor` are part of [`@spinajs/cli`](../cli/README.md); install it too.

## Features

### Checks

| Feature | What it does |
| --- | --- |
| [spinajs doctor](doctor.md) | Find missing registrations, unguarded routes and bad configuration in a built manifest |
| [Diagnostic codes](diagnostics/README.md) | Look up a code that `spinajs build` or `spinajs doctor` printed: meaning, example, fix |
| [SQL rules](10-sql-rules.md) | Check `sql` templates against your models: tables, columns, result rows |
| [Tenancy rules](11-tenancy-rules.md) | Find code that leaves the tenant scope or has none, in an app with tenant models |
| [Cache rules](12-cache-rules.md) | Find cache declarations that do nothing, leak a reply or throw |
| [Authz flow findings](authz-flow.md) | Find queries of access resources that skip `.accessible()`, also through services |
| [N+1 diagnostics](n-plus-one.md) | Find queries in loops, and loops that read a relation nobody loaded |

### What the build records

| Feature | What it does |
| --- | --- |
| [Extracted sections](02-extracted-sections.md) | See which declarations in your source fill which section of the manifest |
| [Route wire format](03-route-wire-format.md) | See the full path of a route and how a client sends each argument |
| [Runtime types](04-runtime-types.md) | See the types the manifest keeps for an app built without decorator metadata |
| [Schema derivation](05-schema-derivation.md) | Get JSON Schemas from the TypeScript types of arguments, replies and messages |
| [Declaration markers](markers.md) | Write a JSDoc tag that tells the compiler what a declaration is, in apps that allow it |

### APIs for scripts and packages

| Feature | What it does |
| --- | --- |
| [Build API](01-build-api.md) | Build a manifest from a script, or ship a manifest fragment with your package |
| [Doctor API](09-doctor-api.md) | Write your own rule, run the rules from a script, format the findings |
| [Compiler plugins](06-compiler-plugins.md) | Write a plugin that extends the build and the doctor in the apps that allow it |
| [SQL analysis](07-sql-analysis.md) | Check one `sql` template from an editor extension, a lint rule or a script |
| [Config types](08-config-types.md) | Generate types for configuration paths from the schemas in a manifest |
| [Recipes](recipes/README.md) | Step-by-step guides, from fixing what the doctor finds to a rule of your own |

## Quick start

Compile the app first, because `spinajs build` reads its compiled configuration. Then run both commands in the app's folder:

```sh
npx spinajs build     # writes app.manifest.json
npx spinajs doctor    # checks it
```

The doctor prints one line per finding and a summary. It exits with `1` when there is an error:

```text
error   HTTP002  src/controllers/orders.ts:21:3  OrdersController.health is a route with no @Access, @Policy, @AllowAnonymous or @Public on it or on its class.
1 error(s), 0 warning(s), 0 info
```

Continue with [Find and fix wiring mistakes with spinajs doctor](recipes/01-fix-doctor-findings.md), or [start the app from its manifest](../manifest/recipes/01-build-and-boot-from-a-manifest.md).

## Not in this package

It has no command of its own: `@spinajs/cli` holds `spinajs build` and `spinajs doctor`. It reads your source and never runs it, and it never starts the DI container. An app with `system.manifest.mode` set to `prefer` or `require` reads its manifest at boot with `@spinajs/manifest`, so production does not need this package.

## What is extracted

One section of the manifest per kind of declaration: services, controllers and routes, models, schedules, queue messages and more. See [Extracted sections](02-extracted-sections.md).

### Runtime types

The manifest also records the types that TypeScript writes as decorator metadata. See [Runtime types](04-runtime-types.md).

## Diagnostics

Every diagnostic has a `code`, a `severity` (`error`, `warning` or `info`), a `message` and, when it points at code, a `source`. [Diagnostic codes](diagnostics/README.md) lists them all.

## TypeScript version

The compiler uses the TypeScript of `@spinajs/compiler-api`, pinned to `~5.9.0`, not the application's. An app can build with TypeScript 7 while the compiler reads the same sources with 5.9.

## Related packages

- [`@spinajs/manifest`](../manifest/README.md): the types, the JSON Schema and the run-time side of the manifest.
- [`@spinajs/compiler-api`](../compiler-api/README.md): the contract of compiler plugins.
- [`@spinajs/cli`](../cli/08-command-reference.md#build): the commands `build`, `doctor` and `generate:config-types`.
- [`@spinajs/openapi`](../openapi/README.md) and [`@spinajs/client`](../client/README.md): an OpenAPI document and a typed client from the manifest.

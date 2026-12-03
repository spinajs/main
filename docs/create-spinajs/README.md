# `create-spinajs`

The option model and the command-line flag parser of the SpinaJS application creator. It exports the allowed templates, databases and package managers, the rules that combine them, and `parseCliArgs()`, which turns an argument list into typed values.

It does **not** create files, install dependencies or ask questions. `package.json` declares no `bin` entry, so the package does **not** run as a command.

<!-- TODO(docs-hook): verify that `npm create spinajs@latest` runs; `HELP_TEXT` describes the command, the source has no entry point for it -->

## Install

```sh
npm install create-spinajs
```

- The package is unscoped: the name is `create-spinajs`, not `@spinajs/create`.
- It needs Node.js `>=22.0.0`.
- It has no runtime dependencies.
- It is ESM only: `import` it, `require()` has no entry.

## Features

| Feature | What it does |
| --- | --- |
| [Command-line flags](01-command-line-flags.md) | `parseCliArgs()` reads the directory and the flags from an argument list; `HELP_TEXT` is the usage text. |
| [Options and combination rules](02-options.md) | The allowed values, the defaults, `checkCombination()`, `detectPackageManager()` and `appName()`. |

## Quick start

```ts sample
import { checkCombination, defaultDatabase, DEFAULT_TEMPLATE, parseCliArgs } from 'create-spinajs';

// my-app --template api-orm
const args = parseCliArgs(process.argv.slice(2));

const template = args.template ?? DEFAULT_TEMPLATE;
const db = args.db ?? defaultDatabase(template);

// throws UsageError for --template api --db postgres
checkCombination(template, db);

console.log(args.directory, template, db); // my-app api-orm sqlite
```

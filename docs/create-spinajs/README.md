# `create-spinajs`

The SpinaJS application creator. It exports the option model, the command-line flag parser, and `scaffold()`, which writes a new application from template layers with a generated `package.json`.

It does **not** install dependencies, create a git repository or ask questions. `package.json` declares no `bin` entry, so the package does **not** run as a command.

It ships the `api` template only. The `api-orm` and `full` templates are accepted as options, but their template layers are **not** in the package.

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
| [Scaffolding](03-scaffolding.md) | `scaffold()` writes the application; template layers, `{{token}}` filling, `.env` secrets and package manager files. |
| [Generated `package.json`](04-generated-package-json.md) | `appPackageJson()` and `appScripts()`: the scripts and the exactly pinned `@spinajs/*` packages. |
| [The `api` template](05-api-template.md) | The application `scaffold()` creates: files, routes, configuration, scripts and tests. |

## Quick start

```ts sample
import { checkCombination, defaultDatabase, DEFAULT_DIRECTORY, DEFAULT_TEMPLATE, detectPackageManager, parseCliArgs, scaffold } from 'create-spinajs';

// my-app --pm pnpm
const args = parseCliArgs(process.argv.slice(2));

const template = args.template ?? DEFAULT_TEMPLATE;
const db = args.db ?? defaultDatabase(template);

// throws UsageError for --template api --db postgres
checkCombination(template, db);

const { root, files } = scaffold({
  directory: args.directory ?? DEFAULT_DIRECTORY,
  template,
  db,
  pm: args.pm ?? detectPackageManager(process.env.npm_config_user_agent),
  install: args.install ?? true,
  git: args.git ?? true,
});

console.log(`Created ${files.length} files in ${root}`);
```

## Related packages

- [`@spinajs/http`](../http/README.md): the controllers and the server of the generated application.
- [`@spinajs/configuration`](../configuration/README.md): loads the `src/config/` files of the generated application.
- [`@spinajs/cli`](../cli/README.md): the `spinajs` command the generated scripts run.
- [`@spinajs/compiler`](../compiler/README.md): `spinajs build` and `spinajs doctor`, run by the `build` and `doctor` scripts.
- [`@spinajs/testing`](../testing/README.md): `useTestApp()`, used by the generated suites.

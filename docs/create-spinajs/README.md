# `create-spinajs`

The SpinaJS application creator. It exports the option model, the command-line flag parser, and `scaffold()`, which writes a new application from template layers with a generated `package.json`.

Its `create-spinajs` bin is what `npm create spinajs@latest my-app` runs. In a terminal it asks for every value no flag gave (directory, template, database, package manager, install, git); with `--yes`, without a terminal, or with `CI` set (not `0` or `false`) it asks nothing and takes the defaults. It then writes the app, installs the dependencies with the chosen package manager, creates a git repository with an initial commit and prints the next steps. Exit codes: `0` created, `1` failure (the files stay in place when the install fails), `2` usage error (the message and the help text), `130` cancelled at a question.

It ships the `api` template only. The `api-orm` and `full` templates are accepted as options, but their template layers are **not** in the package.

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

## Recipes

Step-by-step guides, from the first `npm create spinajs` to CI use and a team creator: [create-spinajs recipes](recipes/README.md).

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

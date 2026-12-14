# `create-spinajs`

The SpinaJS application creator: `npm create spinajs@latest my-app` writes a new app from a template, installs its dependencies with your package manager, creates a git repository with an initial commit and prints the next steps. It writes a new app; it does not change an existing one. It has no runtime dependencies and needs Node.js 22 or later.

To learn the framework through the generated app, start with [Getting started](../getting-started.md).

## Usage

```sh
npm create spinajs@latest my-app
pnpm create spinajs my-app
yarn create spinajs my-app
```

npm reads flags after the package name as its own options, so it needs `--` before the creator's flags: `npm create spinajs@latest my-app -- --template full --yes`. pnpm and Yarn pass them on as they are.

## Options

| Flag | Default | Meaning |
| --- | --- | --- |
| `[directory]` | `spinajs-app` | Where the app is written. It must not exist or be empty. |
| `-t`, `--template <name>` | `api` | `api`, `api-orm` or `full` ([Templates](#templates)) |
| `--db <name>` | `sqlite` for `api-orm` and `full`, `none` for `api` | `sqlite`, `postgres`, `mysql` or `none` |
| `--pm <name>` | the package manager running the command | `npm`, `pnpm` or `yarn` |
| `--no-install` | install | Do not install the dependencies. |
| `--no-git` | create one | Do not create a git repository. |
| `-y`, `--yes` | ask | Ask nothing: take the default for every value no flag gives. |
| `-h`, `--help` | | Print the help text. |
| `-v`, `--version` | | Print the creator's version. |

A wrong flag or combination stops with exit code `2`, the message and the help text:

| Input | Message |
| --- | --- |
| `--template api --db sqlite` | `--db sqlite needs a template with a database: use --template api-orm or --template full.` |
| `--template api-orm --db none` | `--template api-orm needs a database: use --db sqlite, postgres or mysql.` |
| `--template web` | `Unknown template "web". Use one of: api, api-orm, full.` |
| `--git --no-git` | `Use either --git or --no-git, not both.` |
| two directories | `Give one project directory, not 2: a b.` |
| a directory with files | `my-app exists and is not empty. Pick a new directory.` |

Exit codes:

| Code | When |
| --- | --- |
| `0` | The app was created (or `--help`, `--version`). |
| `1` | A failure, such as Node.js older than 22 or a failed install. After a failed install the files stay in place; fix the error and run the install again in the app's directory. |
| `2` | A usage error. |
| `130` | Cancelled at a question (Ctrl+C, Ctrl+D or closed input). |

## Questions and non-interactive runs

In a terminal the creator asks, in this order, for every value no flag gave:

1. `Project directory [spinajs-app]`: asked again while the directory exists and is not empty.
2. `Template (api, api-orm, full) [api]`: only the templates that fit `--db` are offered; when one fits, it is not asked.
3. `Database (sqlite, postgres, mysql) [sqlite]`: for `api-orm` and `full` only.
4. `Package manager (npm, pnpm, yarn)`: the default is the package manager running the command.
5. `Install dependencies now? (y/n) [y]`
6. `Create a git repository? (y/n) [y]`

An empty answer takes the default; an answer that is not a choice asks again.

It asks nothing, and takes the default for every missing value, with `--yes`, without a terminal (stdin is not a TTY), or with the `CI` environment variable set to anything but an empty string, `0` or `false`. Coding agents and CI scripts get the same app as an interactive run with the same flags. `--db` alone picks the template: `--db postgres` without `--template` gives `api-orm`, `--db none` gives `api`.

The git step makes an initial commit when git has a user identity; without one it creates the repository and leaves the commit to you. It creates no repository when git is missing or the directory is inside another git repository.

## Templates

A template is a list of layers under the package's `templates/` folder, copied in order; a later layer replaces a file of the same path.

| Template | Layers |
| --- | --- |
| `api` | `base`, `api` |
| `api-orm --db <d>` | `base`, `orm`, `db-<d>` |
| `full --db <d>` | `base`, `orm`, `db-<d>`, `full` |

Three exceptions to plain copying: every layer's `_env.example` is appended in layer order into `.env.example`; `package.json`, `.env`, `.npmrc` and `.yarnrc.yml` are written by code; a path segment that starts with `_` is written with a leading `.` (`_gitignore` becomes `.gitignore`), because npm leaves dot files out of a published tarball. `README.md` and `AGENTS.md` get the app name, the template and the commands of the chosen package manager filled in.

`api` (npm):

```
.env  .env.example  .gitignore  .mocharc.json  AGENTS.md  CLAUDE.md  README.md  package.json
src/app.ts  src/config/fs.ts  src/config/http.ts  src/config/logger.ts  src/config/system.ts
src/controllers/HealthController.ts  src/controllers/TodoController.ts  src/dto/CreateTodoDto.ts
src/env.ts  src/index.ts
test/health.test.ts  test/support/app.ts  test/support/env.ts  test/todos.test.ts
tsconfig.json  tsconfig.test.json
```

`api-orm --db sqlite` adds `src/config/cli.ts` (the `spinajs` commands import `lib/app.js`), `src/config/db.ts`, `src/config/migrations.ts`, `src/db.ts`, `src/migrations/CreateTodos_2026_12_03_00_00_00.ts`, `src/models/Todo.ts` and `test/support/database.ts`, and replaces `README.md`, `AGENTS.md`, `src/app.ts` (it resolves the ORM), `src/controllers/TodoController.ts` (model-backed) and `test/support/app.ts` (it migrates the test database). `--db postgres` and `--db mysql` add `docker-compose.yml` as well (the database is published on `127.0.0.1` only). `full` adds `src/config/authn.ts`, `src/config/authz.ts`, `src/config/cookie.ts`, `src/config/db-aliases.ts`, `src/config/schedules.ts` and `src/schedules/TodosReport.ts`, and replaces `README.md`, `AGENTS.md`, `src/app.ts` (sign-in, access and the scheduler), `src/controllers/TodoController.ts` (every route guarded by `@Access`) and `test/todos.test.ts`. A layer adds configuration in files of its own, holding only its keys; the configuration merges every file of `src/config/` into one tree. `--pm pnpm` adds `.npmrc`, `--pm yarn` adds `.yarnrc.yml`.

| Feature | What it does |
| --- | --- |
| [Command-line flags](01-command-line-flags.md) | `parseCliArgs()` reads the directory and the flags from an argument list; `HELP_TEXT` is the usage text. |
| [Options and combination rules](02-options.md) | The allowed values, the defaults, `checkCombination()`, `detectPackageManager()` and `appName()`. |
| [Scaffolding](03-scaffolding.md) | `scaffold()` writes the application; template layers, `{{token}}` filling, `.env` secrets and package manager files. |
| [Generated `package.json`](04-generated-package-json.md) | `appPackageJson()` and `appScripts()`: the scripts and the exactly pinned `@spinajs/*` packages. |
| [The `api` template](05-api-template.md) | The application `scaffold()` creates: files, routes, configuration, scripts and tests. |

## Versions
## Recipes

Step-by-step guides, from the first `npm create spinajs` to CI use and a team creator: [create-spinajs recipes](recipes/README.md).

## Quick start

`create-spinajs` is released in the same fixed group as every `@spinajs/*` package, so it always has the framework's version. The generated `package.json` pins every `@spinajs/*` dependency to exactly that version: `npm create spinajs@4.0.0` gives an app on 4.0.0 packages, tested together; `npm create spinajs@latest` gives the latest release.

## Package managers

The configuration finds the packages' own configuration files by walking `node_modules/@spinajs/*`, which needs a flat `node_modules`. So `--pm pnpm` writes `.npmrc` with `node-linker=hoisted`, and `--pm yarn` writes `.yarnrc.yml` with `nodeLinker: node-modules` (no Plug'n'Play). npm needs nothing.

## Environment files

`.env.example` is assembled from the `_env.example` of every layer: `PORT` from the base layer, the connection values of the PostgreSQL and MySQL layers, `COOKIE_SECRET` of `full`. `.env` is a copy with every empty `*_SECRET` value filled with a random value made for this app; `.env.example` keeps them empty. The generated `.gitignore` keeps `.env` out of git.

`src/env.ts` loads `.env` at start, without overriding a variable that is already set: the environment of the process wins.

## Programmatic use

`scaffold()` writes an app and returns its root and the files it wrote. It installs nothing and runs no `git`.

```ts sample
import { scaffold } from 'create-spinajs';

const { root, files } = scaffold({ directory: 'my-app', template: 'api', db: 'none', pm: 'npm', install: false, git: false });

console.log(`Created ${files.length} files in ${root}`);
```

`run(argv)` is the whole command, as the bin calls it; it resolves to the exit code.

## How the templates are tested

`test/e2e/templates.e2e.ts` generates every case into a temporary directory, packs this checkout's `@spinajs/*` packages with `npm pack` and installs the tarballs, then runs the app's own scripts: `npm run build`, `npm run doctor`, `npm run migrate` (templates with a database), `npm test`, and starts the app with `SPINAJS_MANIFEST_MODE=require` until `/health` answers.

```sh
npm run test:templates -w create-spinajs
```

- `CREATE_SPINAJS_CASES=api-orm:sqlite,full:sqlite` picks the cases (`template:db`); by default `api:none`, `api-orm:sqlite` and `full:sqlite` run.
- `CREATE_SPINAJS_KEEP=1` keeps the generated apps to look at after the run.

A case takes several minutes. The `create-spinajs` GitHub workflow runs every case on each pull request that touches `packages/**` and every night, and the `api-orm` cases on PostgreSQL and MySQL against service containers.

On Windows, a checkout made before the template files were marked LF holds CRLF copies. Refresh them once with `git rm -r -q --cached packages/create-spinajs/templates && git checkout -- packages/create-spinajs/templates`; the generated apps get LF either way.

## Related packages

- [`@spinajs/http`](../http/README.md): the controllers and the server of the generated application.
- [`@spinajs/configuration`](../configuration/README.md): loads the `src/config/` files of the generated application.
- [`@spinajs/cli`](../cli/README.md): the `spinajs` command the generated scripts run.
- [`@spinajs/compiler`](../compiler/README.md): `spinajs build` and `spinajs doctor`, run by the `build` and `doctor` scripts.
- [`@spinajs/testing`](../testing/README.md): `useTestApp()`, used by the generated suites.

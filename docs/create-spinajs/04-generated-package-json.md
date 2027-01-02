# Generated `package.json`

`appPackageJson()` builds the `package.json` of a new application: its scripts, its `@spinajs/*` packages and its development tools. [`scaffold()`](03-scaffolding.md) calls it. Call it yourself to inspect or adjust the manifest before you write it.

## How it works

1. You call `appPackageJson(options, version, name)`.
2. It starts the runtime list with the packages every application needs.
3. It adds the ORM packages and one driver when `options.db` is not `none`.
4. It adds the authentication, authorization, scheduler and user packages when `options.template` is `full`.
5. It moves each tool that is already a runtime package out of the development list.
6. `appScripts(options)` gives the scripts.
7. It returns an `AppPackageJson` with both dependency maps sorted by name.

## API

| Export | Signature | Result |
| --- | --- | --- |
| `appPackageJson` | `(options: CreateOptions, version: string, name: string) => AppPackageJson` | The whole manifest object. |
| `appScripts` | `(options: CreateOptions) => Record<string, string>` | The `scripts` map alone. |
| `ownVersion` | `() => string` | The `version` field of the `create-spinajs` package itself. |

### `AppPackageJson`

```ts
interface AppPackageJson {
  name: string;
  version: string;
  private: true;
  type: 'module';
  engines: { node: string };
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  overrides?: Record<string, string>;
}
```

| Field | Value from `appPackageJson()` |
| --- | --- |
| `name` | The `name` argument. |
| `version` | `'0.1.0'` |
| `private` | `true` |
| `type` | `'module'` |
| `engines.node` | `'>=24.11.0'` |
| `scripts` | `appScripts(options)` |
| `dependencies` | The runtime packages, each at `version`. |
| `devDependencies` | The tools at `version`, plus the third-party tools. |
| `overrides` | Not set. |

## Scripts

`appScripts()` reads only `options.template`. A template with a database is `api-orm` or `full`, see [`usesDatabase()`](02-options.md#combination-rules).

| Script | Command | Templates |
| --- | --- | --- |
| `build` | `tsc -p tsconfig.json && spinajs build --fail-on-warning` | all |
| `doctor` | `spinajs doctor --fail-on warning` | all |
| `test` | `<build> && tsc -p tsconfig.test.json && mocha "lib-test/**/*.test.js"` | all |
| `start` | `node lib/index.js` | all |
| `dev` | `<build> && node lib/index.js` | `api` |
| `dev` | `<build> && spinajs migrate-up && node lib/index.js` | `api-orm`, `full` |
| `migrate` | `spinajs migrate-up` | `api-orm`, `full` |
| `migrate:create` | `spinajs migrate-create --dir ./src/migrations --name` | `api-orm`, `full` |

`<build>` stands for the full `build` command. `migrate:create` ends in `--name`: give the migration name as the next argument.

## Dependencies

`appPackageJson()` reads `options.db` and `options.template`.

| Group | Packages | Added when |
| --- | --- | --- |
| Base | `@spinajs/configuration`, `@spinajs/di`, `@spinajs/fs`, `@spinajs/http`, `@spinajs/log` | always |
| ORM | `@spinajs/cli`, `@spinajs/orm`, `@spinajs/orm-cli` | `db` is not `none` |
| Driver | `@spinajs/orm-sqlite`, `@spinajs/orm-postgres` or `@spinajs/orm-mysql` | `db` is `sqlite`, `postgres` or `mysql` |
| Full | `@spinajs/authn`, `@spinajs/authn-http`, `@spinajs/authn-local`, `@spinajs/authn-orm`, `@spinajs/authn-session`, `@spinajs/authz`, `@spinajs/authz-http`, `@spinajs/authz-rbac`, `@spinajs/scheduler`, `@spinajs/session-provider-db`, `@spinajs/users`, `@spinajs/util` | `template` is `full` |

## Development dependencies

| Package | Version | Note |
| --- | --- | --- |
| `@spinajs/cli` | `version` | Left out when it is already a runtime dependency. |
| `@spinajs/compiler` | `version` | |
| `@spinajs/testing` | `version` | |
| `@types/mocha` | `^10.0.1` | |
| `@types/node` | `^22.14.1` | |
| `mocha` | `^10.2.0` | |
| `typescript` | `~5.9.2` | |

## Versions

- Every `@spinajs/*` package gets the exact `version` string: `4.0.0`, not `^4.0.0`.
- `scaffold()` passes `ownVersion()`. `create-spinajs` is released in one fixed version group with `@spinajs/*`, so its own version is the version of every framework package.
- `ownVersion()` reads the `package.json` of the installed `create-spinajs` package on every call.
- The third-party tools keep the ranges of the table above.
- The repository test `test/pinned-versions.test.ts` fails when a pinned package is private, left out of the release (`.changeset/config.json` `ignore`) or at another version than `create-spinajs`.

## Important behaviour

- A database application has `@spinajs/cli` in `dependencies`. `spinajs migrate-up` is a deploy step, so the CLI stays in a production install.
- The scripts follow the template and the dependencies follow the database. `template: 'api'` with `db: 'postgres'` gets the ORM packages and no `migrate` script. [`checkCombination()`](02-options.md#combination-rules) refuses that pair: call it first.
- `appPackageJson()` does **not** validate `name`. Pass the result of [`appName()`](02-options.md#appnamedirectory).
- `appPackageJson()` ignores `options.directory`, `options.pm`, `options.install` and `options.git`.
- The application is always `private` and always ESM.
- `build`, `doctor` and `test` stop on analyzer warnings, not only on errors.
- `test` compiles `test/` to `lib-test/` and runs the compiled suites. It builds the application first.

## Best practices

- Change the returned object, then write it. Do not edit `package.json` text after `scaffold()` wrote it.
- Keep one `version` for every `@spinajs/*` package. `appPackageJson()` takes a single version for that reason.
- Use `appScripts()` when you only print or check the commands.

## Patterns and antipatterns

```ts
// Don't: a hard-coded version drifts from the templates the package ships
appPackageJson(options, '4.0.0', name);

// Do
appPackageJson(options, ownVersion(), name);
```

```ts
// Don't: a directory such as "My Shop" is not a valid package name
appPackageJson(options, ownVersion(), options.directory);

// Do
appPackageJson(options, ownVersion(), appName(options.directory));
```

## Examples

### List the packages of a PostgreSQL application

```ts sample
import { appName, appPackageJson, ownVersion } from 'create-spinajs';
import type { CreateOptions } from 'create-spinajs';

const options: CreateOptions = {
  directory: 'shop-api',
  template: 'api-orm',
  db: 'postgres',
  pm: 'npm',
  install: true,
  git: true,
};

const pkg = appPackageJson(options, ownVersion(), appName(options.directory));

console.log(Object.keys(pkg.dependencies));
// ['@spinajs/cli', '@spinajs/configuration', '@spinajs/di', '@spinajs/fs', '@spinajs/http',
//  '@spinajs/log', '@spinajs/orm', '@spinajs/orm-cli', '@spinajs/orm-postgres']

console.log(Object.keys(pkg.devDependencies));
// ['@spinajs/compiler', '@spinajs/testing', '@types/mocha', '@types/node', 'mocha', 'typescript']
```

### Add a script and a description before writing the manifest

```ts sample
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appPackageJson, ownVersion } from 'create-spinajs';
import type { CreateOptions } from 'create-spinajs';

const options: CreateOptions = {
  directory: 'shop-api',
  template: 'api',
  db: 'none',
  pm: 'npm',
  install: false,
  git: false,
};

const pkg = {
  ...appPackageJson(options, ownVersion(), 'shop-api'),
  description: 'The shop HTTP API',
};
pkg.scripts.lint = 'eslint src';

mkdirSync(options.directory, { recursive: true });
writeFileSync(join(options.directory, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
```

### Print the commands a template runs

```ts sample
import { appScripts, PM_COMMANDS } from 'create-spinajs';
import type { CreateOptions } from 'create-spinajs';

const options: CreateOptions = {
  directory: 'shop-api',
  template: 'full',
  db: 'sqlite',
  pm: 'pnpm',
  install: true,
  git: true,
};

for (const [script, command] of Object.entries(appScripts(options))) {
  console.log(`${PM_COMMANDS[options.pm].run} ${script}  ->  ${command}`);
}
```

## Related

- [Scaffolding](03-scaffolding.md): `scaffold()` writes this object as `package.json`.
- [Options and combination rules](02-options.md): `CreateOptions`, `usesDatabase()` and `appName()`.
- [`spinajs doctor`](../compiler/doctor.md): the check the `doctor` script runs.

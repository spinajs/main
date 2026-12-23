# Options and combination rules

The values a new SpinaJS application is created from: template, database, package manager, directory. This page covers the allowed values, the defaults, the rule that ties a template to a database, and the helpers that derive a package manager and a package name.

## How it works

1. [`parseCliArgs()`](01-command-line-flags.md) gives the values the flags set; the rest is `undefined`.
2. `resolveOptions(args, asker, env)` completes them. For each missing value it asks through `asker`, or takes the default when `asker` is `undefined`.
3. It fills `template` first, then `db` with `defaultDatabase(template)`, and `pm` with `detectPackageManager(env.npm_config_user_agent)`.
4. `checkCombination(template, db)` throws a `UsageError` when the pair does not fit. A pair given by flags is checked before the first question.
5. The result is a complete `CreateOptions` object, the input of [`scaffold()`](03-scaffolding.md).

When only `db` is given, it decides the template: a real database gives `api-orm`, `none` gives `api`. `defaultDatabase()`, `checkCombination()` and the other helpers are exported for code that does not use `resolveOptions()`.

## Allowed values

| Constant | Type | Values |
| --- | --- | --- |
| `TEMPLATES` | `TemplateName` | `api`, `api-orm`, `full` |
| `DATABASES` | `Database` | `sqlite`, `postgres`, `mysql`, `none` |
| `PACKAGE_MANAGERS` | `PackageManager` | `npm`, `pnpm`, `yarn` |

Each constant is a readonly tuple. Each type is the union of its values.

## Defaults

| Export | Value | Meaning |
| --- | --- | --- |
| `DEFAULT_DIRECTORY` | `'spinajs-app'` | the directory when none is given, and the fallback of `appName()` |
| `DEFAULT_TEMPLATE` | `'api'` | the template when none is given |
| `defaultDatabase(template)` | `'none'` for `api`, `'sqlite'` for `api-orm` and `full` | the database when none is given |

## `CreateOptions`

```ts
interface CreateOptions {
  directory: string;
  template: TemplateName;
  db: Database;
  pm: PackageManager;
  install: boolean;
  git: boolean;
}
```

| Field | Meaning |
| --- | --- |
| `directory` | The directory to create, as given. `scaffold()` resolves it; the last segment of the resolved path names the package. |
| `template` | One of `TEMPLATES`. |
| `db` | One of `DATABASES`. |
| `pm` | One of `PACKAGE_MANAGERS`. |
| `install` | Whether to install dependencies. `scaffold()` does not read it. |
| `git` | Whether to create a git repository. `scaffold()` does not read it. |

Every field is required: `CreateOptions` is `ParsedArgs` after all defaults are applied.

## Combination rules

`usesDatabase(template)` is `true` for every template except `api`.

`checkCombination(template, db)` returns nothing when the pair fits and throws a `UsageError` otherwise.

| Template | Allowed `db` | Refused `db` | Message |
| --- | --- | --- | --- |
| `api` | `none` | `sqlite`, `postgres`, `mysql` | `--db sqlite needs a template with a database: use --template api-orm or --template full.` |
| `api-orm`, `full` | `sqlite`, `postgres`, `mysql` | `none` | `--template api-orm needs a database: use --db sqlite, postgres or mysql.` |

## Helpers

### `detectPackageManager(userAgent)`

Reads the name before the first `/` of a user agent string, the format package managers put in the `npm_config_user_agent` environment variable.

| `userAgent` | Result |
| --- | --- |
| `pnpm/9.12.0 npm/? node/v22.11.0 linux x64` | `pnpm` |
| `yarn/4.5.0 npm/? node/v22.11.0 darwin arm64` | `yarn` |
| `npm/10.9.0 node/v22.11.0 win32 x64` | `npm` |
| `undefined`, or any other name | `npm` |

### `appName(directory)`

Derives an npm package name from a directory path:

1. Drops trailing `/` and `\`, then takes the last path segment. Both separators count on every platform.
2. Lower-cases it.
3. Replaces every run of characters outside `a-z`, `0-9`, `.`, `_`, `~`, `-` with one `-`, then collapses repeated `-` into one.
4. Trims leading and trailing `.`, `_` and `-`.
5. Cuts the name to 214 characters.
6. Returns `DEFAULT_DIRECTORY` when nothing is left.

| `directory` | Result |
| --- | --- |
| `/work/my-app` | `my-app` |
| `/work/apps/My App/` | `my-app` |
| `C:\work\Shop_API` | `shop_api` |
| `/work/...` | `spinajs-app` |

### `oneOf(label, value, allowed)`

Returns `value` typed as a member of `allowed`. Throws `UsageError` with `Unknown <label> "<value>". Use one of: <allowed, comma separated>.` when it is not in the list.

### `UsageError`

An `Error` subclass with `name` set to `'UsageError'`. It marks a mistake in the command line: an unknown flag or value, a second directory, a template and database that do not fit.

`parseCliArgs()`, `oneOf()`, `checkCombination()` and [`scaffold()`](03-scaffolding.md#errors) throw it. The command catches it, prints `create-spinajs: <message>` and the help text, and exits with code 2.

## Important behaviour

- `checkCombination()` accepts only complete values. Apply `defaultDatabase()` first, or `--template api-orm` alone has no `db` to check.
- `defaultDatabase()` always returns a pair that passes `checkCombination()`.
- `detectPackageManager()` never throws and never returns a value outside `PACKAGE_MANAGERS`: an unknown agent is `npm`.
- `appName()` reads only the last segment. `/work/My App/` and `My App` give the same name.
- `appName()` does **not** produce scoped names: `@acme/shop` gives `shop`.
- `appName()` never returns an empty string.

## Best practices

- Use `TEMPLATES`, `DATABASES` and `PACKAGE_MANAGERS` to build prompts and validation. A hard-coded list goes stale when a value is added.
- Use `usesDatabase(template)` to decide whether to ask for a database, instead of comparing with `'api'`.
- Pass `process.env.npm_config_user_agent` to `detectPackageManager()`, so `pnpm create` and `yarn create` install with the tool that started them.
- Validate text typed by a user with `oneOf()`: it gives the same message as a wrong flag.

## Patterns and antipatterns

```ts
// Don't: the database default ignores the template, so `--template api` fails the check
const db = args.db ?? 'sqlite';
checkCombination(template, db);

// Do
const db = args.db ?? defaultDatabase(template);
checkCombination(template, db);
```

```ts
// Don't: a directory is not a valid package name ("My App", "C:\work\Shop_API")
const name = options.directory;

// Do
const name = appName(options.directory);
```

## Examples

### Resolve complete options without `resolveOptions()`

`resolveOptions(parseCliArgs(argv), undefined, process.env)` does the same, and lets `--db` choose the template.

```ts sample
import {
  appName,
  checkCombination,
  defaultDatabase,
  DEFAULT_DIRECTORY,
  DEFAULT_TEMPLATE,
  detectPackageManager,
  parseCliArgs,
} from 'create-spinajs';
import type { CreateOptions } from 'create-spinajs';

function resolveOptions(argv: string[]): CreateOptions {
  const args = parseCliArgs(argv);
  const template = args.template ?? DEFAULT_TEMPLATE;
  const db = args.db ?? defaultDatabase(template);

  checkCombination(template, db);

  return {
    directory: args.directory ?? DEFAULT_DIRECTORY,
    template,
    db,
    pm: args.pm ?? detectPackageManager(process.env.npm_config_user_agent),
    install: args.install ?? true,
    git: args.git ?? true,
  };
}

// shop-api --template full --no-git
const options = resolveOptions(process.argv.slice(2));

console.log(appName(options.directory), options);
```

### Validate an answer typed at a prompt

```ts sample
import { DATABASES, oneOf, TEMPLATES, usesDatabase, UsageError } from 'create-spinajs';
import type { Database, TemplateName } from 'create-spinajs';

function readChoice(templateAnswer: string, databaseAnswer: string): { template: TemplateName; db: Database } {
  const template = oneOf('template', templateAnswer, TEMPLATES);
  if (!usesDatabase(template)) return { template, db: 'none' };

  const db = oneOf('database', databaseAnswer, DATABASES);
  if (db === 'none') throw new UsageError(`--template ${template} needs a database.`);
  return { template, db };
}

console.log(readChoice('api-orm', 'postgres')); // { template: 'api-orm', db: 'postgres' }
```

## Related

- [Command-line flags](01-command-line-flags.md): `parseCliArgs()` produces the partial values these rules complete.
- [Scaffolding](03-scaffolding.md): `scaffold()` writes the application from a complete `CreateOptions`.
- [The create command](06-the-create-command.md): `run()`, `resolveOptions()` and the questions.
- [Generated `package.json`](04-generated-package-json.md): `appPackageJson()` picks the packages from `template` and `db`.

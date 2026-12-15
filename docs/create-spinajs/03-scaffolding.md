# Scaffolding

`scaffold()` writes a new SpinaJS application into a directory. It copies the template layers of the chosen template, fills the Markdown files, and adds `.env`, `.env.example` and `package.json`. Use it once you hold complete [`CreateOptions`](02-options.md#createoptions).

It does **not** install dependencies and does **not** create a git repository.

## How it works

1. You call `scaffold(options, version?)`. `version` defaults to `ownVersion()`.
2. `scaffold()` resolves `options.directory` to an absolute path, the `root`.
3. It throws a [`UsageError`](02-options.md#usageerror) when `root` exists and holds at least one entry.
4. [`appName(root)`](02-options.md#appnamedirectory) gives the application name.
5. `layersOf(options.template, options.db)` lists the layer directories under `TEMPLATES_ROOT`.
6. It reads every file of every layer, in layer order. A later layer replaces a file an earlier layer has at the same path.
7. `targetPath()` turns each template path into the path in the application.
8. `fillTokens()` fills the `{{token}}` placeholders of every `.md` file. Other files are copied as they are.
9. The `_env.example` files of all layers are joined into `.env.example`. `envFrom()` makes `.env` from it.
10. [`appPackageJson()`](04-generated-package-json.md) gives `package.json`, written with 2-space indentation.
11. For `pnpm` it adds `.npmrc`, for `yarn` it adds `.yarnrc.yml`.
12. It creates the directories, writes every file and returns a `ScaffoldResult`.

Steps 2 to 11 touch no file in the target. A failure there leaves the target directory as it was.

## API

| Export | Signature | Result |
| --- | --- | --- |
| `scaffold` | `(options: CreateOptions, version?: string) => ScaffoldResult` | Writes the application; returns its root and its files. |
| `layersOf` | `(template: TemplateName, db: Database) => string[]` | The layer directory names, in the order they are applied. |
| `TEMPLATES_ROOT` | `string` | The absolute path of the `templates/` directory of the package. |
| `targetPath` | `(file: string) => string` | The path in the application for a template file path. |
| `fillTokens` | `(text: string, tokens: Record<string, string>) => string` | `text` with every known `{{token}}` replaced. |
| `envFrom` | `(example: string, secret?: () => string) => string` | The `.env` text for an `.env.example` text. |
| `PM_COMMANDS` | `Record<PackageManager, PmCommands>` | The install, run and exec commands of each package manager. |

### `ScaffoldResult`

```ts
interface ScaffoldResult {
  root: string;
  files: string[];
}
```

| Field | Meaning |
| --- | --- |
| `root` | The absolute path of the created application. |
| `files` | Every written file, relative to `root`, with `/` separators, sorted. |

## Template layers

A template is a stack of layers. Each layer is a directory under `TEMPLATES_ROOT`.

| Template | `layersOf(template, db)` |
| --- | --- |
| `api` | `['base', 'api']` |
| `api-orm` | `['base', 'orm', 'db-<db>']` |
| `full` | `['base', 'orm', 'db-<db>', 'full']` |

- `layersOf('api', db)` ignores `db`.
- The package ships every layer: `base`, `api`, `orm`, `db-sqlite`, `db-postgres`, `db-mysql` and `full`. [The `api` template](05-api-template.md) describes the smallest app; the [README](README.md#templates) lists what the others add.

### File conventions of a layer

| Convention | Effect |
| --- | --- |
| A path segment starts with `_` | `targetPath()` writes it with a leading `.`: `_gitignore` becomes `.gitignore`, `src/_hidden/a.ts` becomes `src/.hidden/a.ts`. |
| `_env.example` at the layer root | Appended to `.env.example`, in layer order. It is never replaced by a later layer. |
| A file ends in `.md` | Its `{{token}}` placeholders are filled. |
| Any other file | Copied unchanged. A later layer replaces it. |

npm leaves `.gitignore`, `.npmrc` and other dot files out of a published package. Templates spell them with `_` for that reason.

## Tokens

`scaffold()` fills these tokens in `.md` files.

| Token | Value |
| --- | --- |
| `{{name}}` | The application name, from `appName(root)`. |
| `{{template}}` | `options.template`. |
| `{{install}}` | `PM_COMMANDS[options.pm].install` |
| `{{run}}` | `PM_COMMANDS[options.pm].run` |
| `{{exec}}` | `PM_COMMANDS[options.pm].exec` |
| `{{dbStart}}` | `docker compose up -d` and a newline for `postgres` and `mysql`, empty otherwise. |

`fillTokens()` matches `{{word}}`, where `word` is letters, digits and `_`. A token with no value in `tokens` stays in the text as it is.

### `PM_COMMANDS`

| Package manager | `install` | `run` | `exec` |
| --- | --- | --- | --- |
| `npm` | `npm install` | `npm run` | `npx` |
| `pnpm` | `pnpm install` | `pnpm` | `pnpm exec` |
| `yarn` | `yarn` | `yarn` | `yarn` |

Put a script name after `run` and a binary name after `exec`: `pnpm build`, `npx spinajs doctor`.

## Environment files

- `.env.example` is the joined `_env.example` text of all layers.
- `.env` is `envFrom(.env.example)`.
- `envFrom()` fills every line of the form `<NAME>_SECRET=` that has an empty value. Each one gets its own secret.
- The default secret is 32 random bytes from `node:crypto`, written as 43 `base64url` characters.
- A line with a value, and a line whose name does not end in `_SECRET`, stay unchanged.
- Pass `secret` to supply your own generator. It is called once per filled line.

## Package manager files

| `options.pm` | File | Content |
| --- | --- | --- |
| `npm` | none | |
| `pnpm` | `.npmrc` | `node-linker=hoisted` |
| `yarn` | `.yarnrc.yml` | `nodeLinker: node-modules` |

The SpinaJS configuration reads `node_modules/@spinajs/*`. The isolated layout of pnpm hides transitive packages there, and Yarn Plug'n'Play has no `node_modules` at all. Both files select a flat `node_modules` directory.

## Errors

| Case | Error |
| --- | --- |
| `root` exists and is not empty | `UsageError`: `<options.directory> exists and is not empty. Pick a new directory.` |
| `root` exists and is a file | The Node.js `ENOTDIR` error. |
| A layer directory is missing (`db-none` from `api-orm` or `full` with `db: 'none'`, a pair `checkCombination()` refuses) | The Node.js `ENOENT` error. |

An existing empty directory is accepted.

## Important behaviour

- The name comes from the resolved path, not from the argument. `directory: '.'` names the application after the current directory.
- `scaffold()` does **not** call [`checkCombination()`](02-options.md#combination-rules). Call it first. `template: 'api'` with `db: 'postgres'` writes the `api` files and adds the ORM packages to `package.json`.
- `scaffold()` does **not** read `options.install` and `options.git`.
- It reads layers only from `TEMPLATES_ROOT`. It takes no custom template directory.
- It never overwrites: a directory with a single file, hidden files included, is refused.
- Template files are read as UTF-8 text with `\r\n` turned into `\n`, and written as UTF-8, so a Windows checkout that holds CRLF copies still writes LF apps.
- Tokens are filled in `.md` files only. A `{{name}}` in a `.ts` or `.json` template file is copied as it is.
- Every segment that starts with `_` is renamed. A template cannot ship a file whose name starts with `_`.
- `.env` holds generated secrets. The `base` layer lists it in `.gitignore`.
- The pinned `@spinajs/*` version is `version`. See [Generated `package.json`](04-generated-package-json.md#versions).

## Best practices

- Run `checkCombination(template, db)` before `scaffold()`, so a wrong pair fails with a `UsageError` and not with `ENOENT`.
- Catch `UsageError` from `scaffold()` the same way as from `parseCliArgs()`: print the message, exit with a usage code.
- Print the next steps from `PM_COMMANDS[options.pm]`, so the text matches the package manager of the application.
- Pass `version` only in tests. The default pins the `@spinajs/*` packages to the release the templates were written for.
- Use `ScaffoldResult.files` for the summary you print. Do not walk the directory again.

## Patterns and antipatterns

```ts
// Don't: a template and database that do not fit fail late, with ENOENT for a layer such as "db-none"
scaffold(options);

// Do: the same mistake is a UsageError with a message for the user
checkCombination(options.template, options.db);
scaffold(options);
```

```ts
// Don't: the hint is wrong for pnpm and yarn
console.log('npm install && npm run build');

// Do
const pm = PM_COMMANDS[options.pm];
console.log(`${pm.install} && ${pm.run} build`);
```

## Examples

### Create an `api` application and print the next steps

```ts sample
import { checkCombination, PM_COMMANDS, scaffold, UsageError } from 'create-spinajs';
import type { CreateOptions } from 'create-spinajs';

const options: CreateOptions = {
  directory: 'shop-api',
  template: 'api',
  db: 'none',
  pm: 'pnpm',
  install: false,
  git: false,
};

try {
  checkCombination(options.template, options.db);

  const { root, files } = scaffold(options);
  const pm = PM_COMMANDS[options.pm];

  console.log(`Created ${files.length} files in ${root}`);
  console.log(`cd ${options.directory}`);
  console.log(pm.install);
  console.log(`${pm.run} build`);
  console.log(`${pm.run} start`);
} catch (err) {
  if (!(err instanceof UsageError)) throw err;
  console.error(err.message);
  process.exit(2);
}
```

### Create the application in the current directory

```ts sample
import { scaffold } from 'create-spinajs';

// Run from an empty directory named "Shop API": package.json gets the name "shop-api".
const { root } = scaffold({
  directory: '.',
  template: 'api',
  db: 'none',
  pm: 'npm',
  install: false,
  git: false,
});

console.log(root);
```

### Fill the secrets of an environment file

```ts sample
import { envFrom } from 'create-spinajs';

const example = 'PORT=3000\nSESSION_SECRET=\nJWT_SECRET=\nAPI_SECRET=kept\n';

console.log(envFrom(example));
// PORT=3000
// SESSION_SECRET=<43 random characters>
// JWT_SECRET=<43 other random characters>
// API_SECRET=kept
```

### Fill a text with the commands of a package manager

```ts sample
import { fillTokens, PM_COMMANDS } from 'create-spinajs';

const text = 'Run `{{install}}`, then `{{run}} build` and `{{exec}} spinajs doctor`. See {{docs}}.';

const { install, run, exec } = PM_COMMANDS.yarn;

console.log(fillTokens(text, { install, run, exec }));
// Run `yarn`, then `yarn build` and `yarn spinajs doctor`. See {{docs}}.
```

## Related

- [Options and combination rules](02-options.md): `CreateOptions`, `checkCombination()` and `appName()`.
- [Generated `package.json`](04-generated-package-json.md): the scripts and the dependencies `scaffold()` writes.
- [The `api` template](05-api-template.md): the files of the `base` and `api` layers.

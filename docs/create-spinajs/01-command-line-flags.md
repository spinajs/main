# Command-line flags

`parseCliArgs()` turns an argument list into a typed `ParsedArgs` object. Use it to read the project directory and the flags of the `create-spinajs` command line. `HELP_TEXT` is the usage text for the same flags.

## How it works

1. You call `parseCliArgs(argv)` with the arguments after the script name, for example `process.argv.slice(2)`.
2. `parseCliArgs()` passes them to `parseArgs()` of `node:util` in strict mode, with positionals allowed.
3. It refuses more than one positional. The single positional becomes `directory`.
4. It checks `--template`, `--db` and `--pm` against `TEMPLATES`, `DATABASES` and `PACKAGE_MANAGERS` with `oneOf()`.
5. It merges each `--<flag>` / `--no-<flag>` pair into one `boolean | undefined` value.
6. It returns `ParsedArgs`. Every mistake on the way throws a [`UsageError`](02-options.md#usageerror).

## Flags

| Flag | Short | Value | `ParsedArgs` field | Result |
| --- | --- | --- | --- | --- |
| `[directory]` | | one positional | `directory` | the string as given, `undefined` when absent |
| `--template <name>` | `-t` | `api`, `api-orm`, `full` | `template` | the value, `undefined` when absent |
| `--db <name>` | | `sqlite`, `postgres`, `mysql`, `none` | `db` | the value, `undefined` when absent |
| `--pm <name>` | | `npm`, `pnpm`, `yarn` | `pm` | the value, `undefined` when absent |
| `--install`, `--no-install` | | | `install` | `true`, `false`, `undefined` when neither is given |
| `--git`, `--no-git` | | | `git` | `true`, `false`, `undefined` when neither is given |
| `--yes` | `-y` | | `yes` | `true`, `false` when absent |
| `--help` | `-h` | | `help` | `true`, `false` when absent |
| `--version` | `-v` | | `version` | `true`, `false` when absent |

Both `--db mysql` and `--db=mysql` are accepted.

## `ParsedArgs`

```ts
interface ParsedArgs {
  directory?: string;
  template?: TemplateName;
  db?: Database;
  pm?: PackageManager;
  install?: boolean;
  git?: boolean;
  yes: boolean;
  help: boolean;
  version: boolean;
}
```

`undefined` means "no flag gave this value". The caller decides it: with a default or with a question.

## Errors

Every error is a `UsageError`.

| Input | Message |
| --- | --- |
| `--template web` | `Unknown template "web". Use one of: api, api-orm, full.` |
| `--db oracle` | `Unknown database "oracle". Use one of: sqlite, postgres, mysql, none.` |
| `--pm bun` | `Unknown package manager "bun". Use one of: npm, pnpm, yarn.` |
| `--git --no-git` | `Use either --git or --no-git, not both.` |
| `--install --no-install` | `Use either --install or --no-install, not both.` |
| `a b` | `Give one project directory, not 2: a b.` |
| `--force` | `Unknown option '--force'.` |

An error of `parseArgs()` itself (unknown option, missing value) keeps only the first sentence of the Node.js message.

## `HELP_TEXT`

`HELP_TEXT` is a string constant with the usage line, every flag and its default. `parseCliArgs()` does not print it: it only sets `help: true`.

The text states these defaults. `parseCliArgs()` applies none of them.

| Value | Default in `HELP_TEXT` | Source of the default |
| --- | --- | --- |
| `[directory]` | `spinajs-app` | `DEFAULT_DIRECTORY` |
| `--template` | `api` | `DEFAULT_TEMPLATE` |
| `--db` | `sqlite` for `api-orm` and `full`, `none` for `api` | `defaultDatabase()` |
| `--pm` | the package manager running the command | `detectPackageManager()` |

The usage line is `npm create spinajs@latest [directory] -- [options]`: with `npm create`, the flags come after `--`.

<!-- TODO(docs-hook): verify that `--yes`, no terminal, or `CI` set skip every question; `HELP_TEXT` says so, the source has no code that asks -->

## Important behaviour

- `parseCliArgs()` does **not** read `process.argv`. Pass the argument list.
- It applies **no** defaults. Fields without a flag stay `undefined`; `yes`, `help` and `version` are `false`.
- It does **not** check the template and database together. Call [`checkCombination()`](02-options.md#combination-rules) after the defaults are in.
- It is strict: an unknown flag throws, it is never ignored.
- `--install` and `--git` are accepted but not listed in `HELP_TEXT`.
- `--help` and `--version` do not stop the validation. `--help --template web` throws before the caller sees `help: true`.

## Best practices

- Catch `UsageError` and print `err.message` followed by `HELP_TEXT`. Let every other error propagate: it is a bug, not a user mistake.
- Check `args.help` and `args.version` first, before you resolve defaults or call `checkCombination()`.
- Resolve `template` before `db`: `defaultDatabase()` needs the template.

## Patterns and antipatterns

```ts
// Don't: `||` turns --no-install (false) back into true
const install = args.install || true;

// Do
const install = args.install ?? true;
```

```ts
// Don't: the script path and the node binary become positionals
parseCliArgs(process.argv);

// Do
parseCliArgs(process.argv.slice(2));
```

## Examples

### Report a wrong flag with the usage text

```ts sample
import { HELP_TEXT, parseCliArgs, UsageError } from 'create-spinajs';
import type { ParsedArgs } from 'create-spinajs';

function readArgs(argv: string[]): ParsedArgs {
  try {
    return parseCliArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`${err.message}\n\n${HELP_TEXT}`);
    process.exit(2);
  }
}

const args = readArgs(process.argv.slice(2));

if (args.help) {
  console.log(HELP_TEXT);
  process.exit(0);
}

console.log(args.directory ?? 'no directory given');
```

### Find the values no flag gave

```ts sample
import { parseCliArgs } from 'create-spinajs';

// my-app --db postgres
const args = parseCliArgs(['my-app', '--db', 'postgres']);

const missing = (['template', 'db', 'pm', 'install', 'git'] as const).filter((key) => args[key] === undefined);

console.log(missing); // ['template', 'pm', 'install', 'git']
```

## Related

- [Options and combination rules](02-options.md): the allowed values, the defaults and the checks that run on the parsed flags.
- [Scaffolding](03-scaffolding.md): `scaffold()` creates the application from the completed values.

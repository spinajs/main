# Running the CLI

The `spinajs` bin boots the framework, builds the command tree from every discovered command and runs the one named on the command line. Use it from a terminal, an npm script or a CI step.

## How it works

1. **Entry.** `spinajs` runs `lib/cli.js` (`src/cli.ts`). It turns on Node's compile cache, then imports `run-cli.js`, whose import of `args.js` registers the default [argv provider](06-argv-provider.md) under `CLI_ARGV_PROVIDER`. The cache keeps the compiled framework modules for the next run in a per-user dir (`~/.cache/spinajs/compile-cache`, `%LOCALAPPDATA%\spinajs\compile-cache` on Windows; see [`@spinajs/util/compile-cache`](../util/15-compile-cache.md)), never in the shared temp dir. `NODE_COMPILE_CACHE` picks another dir and `NODE_DISABLE_COMPILE_CACHE=1` turns it off. A cache dir that cannot be created, or that another user could write to, leaves the cache off without a message.
2. **Module loading.** `@spinajs/di` loads every scanned file with `import()`.
3. **Bootstrappers.** `DI.resolve(Array.ofType(Bootstrapper))` returns every `Bootstrapper` registered by the modules loaded so far; the bin awaits `bootstrap()` on each.
4. **Configuration.** `await DI.resolve(Configuration)` loads every config file, including each `@spinajs/*` package's `system.dirs.cli` entry, and reads `--app`, `--env`, `--apppath` and `--config-path` from `process.argv`.
5. **App modules.** The bin imports each module `system.cli.imports` lists, one after another, in list order (see [Configuration](#configuration)). This is how a command sees what the application registers at import: an ORM driver, its models, migrations a package exports. It is also the place for a replacement the stock bin should use, such as a [`Cli` subclass](07-cli-service.md#cli-custom-implementation) or a [replaced command](02-commands.md#clicommand-replace-a-shipped-commands-behaviour). A module that fails to import stops the run. Then the bin resolves the list again and runs the bootstrappers that have not run yet: those registered by these modules and by the modules the config files imported, and those they register in turn; each bootstrapper runs once. See [Who runs bootstrappers](../di/10-service-lifecycle.md#who-runs-bootstrappers). Their configuration schemas apply; they run after the configuration loaded, so one that must act before it (eg. one adding a config source) has no effect under the bin.
6. **Logger.** `resolveCliLog()` returns the framework `Log` named `CLI` when an implementation is registered, else `InternalLoggerProxy`. It logs `Welcome to spinajs cli...` at `success` level.
7. **Command files.** The bin imports the files of `system.dirs.cli` and runs the bootstrappers they and their imports registered. A bootstrapper that ran in step 3 or 5 does not run again.
8. **Run.** `await DI.resolve(Cli)` runs [`Cli.resolve()`](07-cli-service.md): it builds the commander tree from the imported command files and parses argv. The chosen command's `execute()` runs inside this call.
9. **Exit.** On success the bin calls `process.exit(process.exitCode ?? 0)`. On an error in any of steps 3 to 8 it writes the message to stderr, unless it is a `CommanderError`, which is already reported. When a `Log` implementation is registered, the message also goes to the `CLI` logger and the log targets get up to 2 seconds to flush. Then it calls `process.exit(-1)`.

```mermaid
sequenceDiagram
  participant Bin as spinajs (run-cli.ts)
  participant DI
  participant Conf as Configuration
  participant Cli
  participant Cmd as CliCommand
  Bin->>DI: resolve(Array.ofType(Bootstrapper)), bootstrap() each
  Bin->>DI: resolve(Configuration)
  DI->>Conf: load config files, read --app/--env/--apppath/--config-path
  Bin->>Bin: import each system.cli.imports entry, in order
  Bin->>DI: resolve(Array.ofType(Bootstrapper)), bootstrap() those not run yet
  Bin->>Cli: import the files in system.dirs.cli
  Bin->>DI: resolve(Array.ofType(Bootstrapper)), bootstrap() those not run yet
  Bin->>DI: resolve(Cli)
  DI->>Cli: resolve()
  Cli->>Cli: build commander tree
  Cli->>DI: resolve(CLI_ARGV_PROVIDER)
  Cli->>DI: resolve(command class) (invoked command only)
  Cli->>Cmd: onCreation, onPreAction, execute, onPostAction
  Bin->>Bin: flush the log targets, process.exit(process.exitCode ?? 0)
```

## Command line

| Form | Result |
| --- | --- |
| `spinajs` | Prints the program help, exit code `0` |
| `spinajs --help`, `spinajs <command> --help` | Prints help to stdout, exit code `0` |
| `spinajs --version` | Prints the installed `@spinajs/cli` version, exit code `0` |
| `spinajs <command> [args] [options]` | Runs the command |
| `spinajs <parent> <child> [args] [options]` | Runs a [subcommand](02-commands.md#subcommands) |

The program is named `spinajs` with the description `SpinaJS command line interface`; neither is configurable.

### Framework options

These options belong to `@spinajs/configuration`. The default argv provider removes them before commander parses, so commands never see them and never reject them as unknown.

| Option | Forms removed | Purpose |
| --- | --- | --- |
| `--app` | `--app web`, `--app=web` | Selects the application whose config is loaded |
| `--env` | `--env production`, `--env=production` | Selects the environment |
| `--apppath` | `--apppath ./apps`, `--apppath=./apps` | Overrides the applications base directory |
| `--config-path` | `--config-path ./deploy/config`, `--config-path=./deploy/config` | Adds one config folder, as the `cfgCustomPaths` option does |

## Exit codes

| Situation | Exit code | Output |
| --- | --- | --- |
| Command finished, `process.exitCode` unset | `0` | Command output |
| Command finished and set `process.exitCode` | That value | Command output |
| Help, version, or no arguments | `0` | Help or version on stdout |
| Unknown command or option, missing required argument or option, value outside `choices`, conflicting options | `-1` | Commander's message, with a "did you mean" suggestion where one fits, and the usage help |
| A command name where no command was found at all | `-1` | `error: no application found in <dir>: '<name>' is not a command here. Run spinajs from the application directory.` |
| `execute()` or a hook throws | `-1` | The error message |
| The invoked command cannot be resolved from DI | `-1` | `Cannot resolve command ...` in the log, and the error message |
| A bootstrapper or the configuration throws | `-1` | The error message |
| `system.cli.imports` is not a list of paths | `-1` | `Invalid configuration: system.cli.imports must be array ...` |
| A `system.cli.imports` module cannot be imported, or throws while it loads | `-1` | `Cannot import <entry> ( system.cli.imports ): <message>` |

The shell sees `-1` as `255` on POSIX. Where the message goes:

| Message | `Log` registered (`@spinajs/log` is loaded) | No `Log` registered |
| --- | --- | --- |
| Commander's own (wrong command line, no application) | The `CLI` logger at `error` level | stderr |
| Any other error | stderr, and the `CLI` logger with the whole error: its stack and cause show in a target that prints `${error:stack}` | stderr |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `system.cli.imports` | `string[]` | `[]` | file paths, absolute or relative to the working directory, or `file:` URLs | Modules the bin imports after the configuration loads and before it builds the command tree, in list order, followed by the `Bootstrapper`s they register. An app's list replaces a package's (see [Arrays](../configuration/01-configuration-service.md#arrays)). Schema `spinajs/cli.configuration.schema.json`, registered when the bin starts. |

List the modules whose import registers what your commands need: the module that imports your ORM driver, your models, a package whose migrations `migrate-up` must apply. Without them the bin loads your config files and its command directories, nothing else, so `migrate-up` fails with `ORM connection driver ... not registered` or applies the migrations of only the modules something else happened to import.

```ts title="src/config/cli.ts"
export default {
  system: {
    cli: {
      // the built files, since the bin runs on lib/
      imports: ['./lib/db.js', './lib/models/index.js'],
    },
  },
};
```

```ts title="src/db.ts"
import '@spinajs/orm-sqlite';
```

The paths name files, not packages: put `import '@spinajs/some-package'` in a listed module to load a package. Paths resolve against the working directory, not the config file, also with `--app` and `--apppath`; for a path relative to the config file, build an absolute one: `join(import.meta.dirname, '../db.js')`. Keep the listed modules free of startup work (no `startApp()`, no server): the bin runs every command after them, `--help` and `--version` included.

## Built-in command: `configuration:dump`

`DumpConfiguration` (`src/cli/DumpConfig.ts`) ships in this package's own command directory.

| Command | Option | Effect |
| --- | --- | --- |
| `configuration:dump` | `-p, --path <path>` | Prints the whole merged configuration (`Configuration.RootConfig`), or the value at the dotted `path`, to stdout as indented JSON |

It is not exported from `@spinajs/cli`.

## Important behaviour

- `--help` and `--version` resolve `Cli` cleanly: commander throws a `CommanderError` with `exitCode` `0`, and `Cli.resolve()` swallows it.
- `--version` reads `@spinajs/cli/package.json` through `createRequire` anchored at `process.cwd()`. Run outside a project that has `@spinajs/cli` installed, it prints `0.0.0`.
- The welcome line is logged before every run, also before `--version` output. Log lines and data of a command can share stdout, so give a program its data in the file of an `--out` option. See [What a command prints](02-commands.md#what-a-command-prints).
- Only the invoked command and the commands on its dispatch path (its parents) are resolved from DI. A command whose dependencies are unavailable, eg. a database, does not break other commands. See [Commands](02-commands.md#how-it-works).
- When the command resolves, the bin flushes the log targets, for at most 2 seconds, and calls `process.exit()`. Work the command started but did not await (timers, open sockets, unflushed streams) is cut off. A command that calls `process.exit()` itself loses the log lines still in a buffer: set `process.exitCode` and return instead.
- A [`FileTarget`](../log/05-file-target.md) writes only once `fsService` is started, and the bin does not start it. When the command does not use it either, no line of that run reaches the file. Start it in a module of `system.cli.imports`, with `await DI.resolve(fsService)`.
- `configuration:dump` prints every configuration value, including secrets. Mind where a CI job stores its output.
- `system.cli.imports` runs code: every entry is imported. Set it in the app's config files, not from a remote or user-editable config source.
- A bootstrapper that a command file loads, your own or a package's, runs for every command, also for `build` and `--version`. When it throws, the command fails, for example because it calls `registerConfigurationSchema()` and the schema refuses a value that is absent in a build stage. Register such a schema [at import](../configuration/06-schema-validation.md#schemas-register-for-a-module) instead: a value it refuses is then only logged, and a read of that section throws.

## Best practices

- Report a condition with `process.exitCode = 1` and return, instead of throwing. The bin honours it and the output stays clean.
- Await everything in `execute()`. The bin exits as soon as `execute()` settles.
- Pass `--app` and `--env` to every `spinajs` call in CI, so the command reads the same config as the deployed app.
- Use `configuration:dump -p <path>` to check what a command will read, eg. `spinajs configuration:dump -p system.dirs.cli`.

## Patterns and antipatterns

```ts
// Don't: throwing for an expected result logs an error line and exits with -1, which CI cannot tell apart from a crash
public async execute(): Promise<void> {
  if (pending.length > 0) throw new Error('migrations pending');
}

// Do
public async execute(): Promise<void> {
  if (pending.length > 0) {
    this.Log.warn({ pending: pending.length }, '${pending} migrations pending');
    process.exitCode = 1;
  }
}
```

## Examples

### Fail a CI step when a backup is older than a day

```ts sample
import { statSync } from 'fs';
import { Log, Logger } from '@spinajs/log';
import { CliCommand, Command, Option } from '@spinajs/cli';

interface BackupCheckOptions {
  file: string;
  maxAgeHours: number;
}

// spinajs backup:check --file /var/backups/db.sql.gz --env production
@Command('backup:check', 'Exits with code 1 when the backup file is missing or too old')
@Option('-f, --file <file>', true, 'backup file to check')
@Option('-m, --max-age-hours <hours>', false, 'maximum age in hours', 24, (v) => parseInt(v, 10))
export class BackupCheckCommand extends CliCommand {
  @Logger('backup')
  protected Log: Log;

  public async execute(options: BackupCheckOptions): Promise<void> {
    let ageHours: number;
    try {
      ageHours = (Date.now() - statSync(options.file).mtimeMs) / 3_600_000;
    } catch {
      this.Log.error({ file: options.file }, 'MISSING ${file}');
      process.exitCode = 1;
      return;
    }

    const fields = { file: options.file, age: ageHours.toFixed(1) };
    if (ageHours > options.maxAgeHours) {
      this.Log.error(fields, 'STALE ${file} (${age}h)');
      process.exitCode = 1;
      return;
    }
    this.Log.info(fields, 'OK ${file} (${age}h)');
  }
}
```

### npm scripts

```json
{
  "scripts": {
    "config:dump": "spinajs configuration:dump --env development",
    "migrate": "spinajs migrate-up --app api --env production"
  }
}
```

## Related

- [Command discovery](05-command-discovery.md): which files the bin loads as commands.
- [Argv provider](06-argv-provider.md): what argv the parser receives.
- [`Cli` service](07-cli-service.md): run the same flow from your own entry point.

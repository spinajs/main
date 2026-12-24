# `@spinajs/cli`

SpinaJS command line module. Build CLI commands as DI-managed classes using
decorators — with full access to SpinaJS features (dependency injection,
logging, configuration, intl) inside your command code.

Built on top of [commander](https://github.com/tj/commander.js).

## Documentation

Full documentation lives in [docs/cli](../../docs/cli/README.md):

- [Running the CLI](../../docs/cli/01-running-the-cli.md)
- [Commands](../../docs/cli/02-commands.md)
- [Arguments and options](../../docs/cli/03-arguments-and-options.md)
- [Lifecycle hooks and commander access](../../docs/cli/04-lifecycle-hooks.md)
- [Command discovery](../../docs/cli/05-command-discovery.md)
- [Argv provider](../../docs/cli/06-argv-provider.md)
- [`Cli` service](../../docs/cli/07-cli-service.md)
- [Command reference](../../docs/cli/08-command-reference.md)

## Installation

```bash
npm install @spinajs/cli
```

## Examples

Runnable examples for each feature set live in [examples/](examples/) — see
[examples/README.md](examples/README.md) for the full list:

- [basic command](examples/01-basic.ts)
- [choices & variadic arguments](examples/02-choices-variadic.ts)
- [subcommands & aliases](examples/03-subcommands.ts)
- [lifecycle hooks & `onCreation`](examples/04-hooks-and-oncreation.ts)
- [config- and env-backed options](examples/05-config-and-env.ts)
- [advanced options (conflicts, negatable, preset)](examples/06-advanced-options.ts)

## Writing a command

A command is a class extending `CliCommand`, decorated with `@Command` and
(optionally) `@Argument` / `@Option`. The `execute` method receives the
parsed arguments in declaration order, followed by an options object.

```ts
import { Log, Logger } from '@spinajs/log';
import { CliCommand, Command, Argument, Option } from '@spinajs/cli';

interface GreetOptions {
  loud: boolean;
}

@Command('greet', 'Greets a user')
@Argument('name', true, 'who to greet')
@Option('-l, --loud', false, 'shout the greeting', false)
export class GreetCommand extends CliCommand {
  @Logger('greet')
  protected Log: Log;

  public async execute(name: string, options: GreetOptions): Promise<void> {
    const msg = `Hello, ${name}!`;
    this.Log.info(options.loud ? msg.toUpperCase() : msg);
  }
}
```

### Decorators

Each decorator has a **positional** form (simple cases) and an **object** form
(full configuration). The two are equivalent:

```ts
// positional
@Option('-t, --timeout <ms>', true, 'request timeout', undefined, (v) => parseInt(v))

// object form — unlocks choices / env / configKey
@Option({ flags: '-t, --timeout <ms>', required: true, description: 'request timeout', parser: (v) => parseInt(v) })
```

| Decorator | Positional signature |
| --- | --- |
| `@Command` | `(nameAndArgs, description, opts?)` |
| `@Argument` | `(name, required, description?, defaultValue?, parser?)` |
| `@Option` | `(flags, required?, description?, defaultValue?, parser?)` |

**`@Command` object form** — `{ nameAndArgs, description, ... }`:

| Field | Effect |
| --- | --- |
| `aliases` | alternate names the command can be invoked by |
| `summary` | short text shown in the parent command list |
| `usage` | custom usage string |
| `parent` | nest this command under another (matched by the parent's first name token) |
| `allowUnknownOption` / `allowExcessArguments` | relax parsing |
| `passThroughOptions` / `enablePositionalOptions` | positional/pass-through option handling |
| `helpText` | extra help sections — `[{ position, text }]` (commander `addHelpText`) |
| `configureHelp` | customize help formatting (commander `configureHelp`) |

**`@Argument` object form** — `{ name, required, ... }`:

| Field | Effect |
| --- | --- |
| `choices` | restrict the value to an enum set (validated) |
| `variadic` | collect multiple values into an array (`name...`) |
| `defaultValue` / `parser` | as in the positional form |

**`@Option` object form** — `{ flags, required, ... }`:

| Field | Effect |
| --- | --- |
| `choices` | restrict the value to an enum set (validated) |
| `env` | read the value from an environment variable when not passed |
| `configKey` | fall back to a `@spinajs/configuration` value as the default |
| `conflicts` | option name(s) this option cannot be combined with |
| `implies` | other option values implied when this option is set |
| `preset` | value used for an optional-value option (`--x [val]`) given without a value |
| `defaultValue` / `parser` | as in the positional form |

Negatable (`--no-sauce`) and optional-value (`--cheese [type]`) options need no
extra fields — express them in the `flags` string; commander handles the rest.

Notes:
- `required` arguments render as `<name>`, optional ones as `[name]`; `variadic` appends `...`.
- A `parser` converts the raw string value, e.g. `(v) => parseInt(v)`.
- A required `@Option` cannot have a default value (incl. `configKey`) — it is ignored with a warning.

### Subcommands

Nest commands by giving a child the parent's name via `parent`:

```ts
@Command({ nameAndArgs: 'db', description: 'database commands' })
export class DbCommand extends CliCommand { /* ... */ }

@Command({ nameAndArgs: 'migrate', description: 'run migrations', parent: 'db' })
export class DbMigrateCommand extends CliCommand { /* ... */ }
// invoked as:  spinajs db migrate
```

### Lifecycle hooks

Override `onCreation`, `onPreAction`, or `onPostAction` to tap into the command
lifecycle. `onCreation` hands you the raw commander `Command` for anything the
decorators don't cover:

```ts
export class GreetCommand extends CliCommand {
  public onCreation(command: CommanderCommand): void {
    command.addHelpText('after', '\nExample: spinajs greet World');
  }

  public onPreAction(): void { /* runs before execute */ }
  public onPostAction(): void { /* runs after execute */ }

  public async execute(): Promise<void> { /* ... */ }
}
```

### Using commander directly

The commander surface is re-exported from `@spinajs/cli` so you don't need a
direct dependency on commander. The `Command`/`Option`/`Argument` classes are
aliased (`CommanderCommand`, `CommanderOption`, `CommanderArgument`) to avoid
colliding with the decorators of the same name.

## Registering commands

Commands are auto-discovered from the directories listed under the
`system.dirs.cli` configuration key:

```ts
{
  system: {
    dirs: {
      cli: [ '/abs/path/to/commands' ],
    },
  },
}
```

## Running

The package ships a `spinajs` bin:

```bash
spinajs greet World --loud
spinajs --version
spinajs --help
```

The following framework options are consumed by `@spinajs/configuration`
(not by your commands) and are stripped before parsing:

| Option | Purpose |
| --- | --- |
| `--app <name>` | select the running app |
| `--env <name>` | select the environment |
| `--apppath <path>` | override the app base directory |
| `--config-path <path>` | add one config folder |

## Framework integration

The wrapper wires commander into the rest of SpinaJS:

- **Logging** — commander's error output (and after-error help) is routed
  through `@spinajs/log` (`Log.error`); `--help`/`--version` still print to
  stdout. Unknown commands/options get "did you mean" suggestions.
- **Configuration** — options can fall back to a config value via `configKey`,
  and framework options (`--app`/`--env`/`--apppath`/`--config-path`) are consumed by
  `@spinajs/configuration` and stripped before parsing.
- **Internationalization** — when `@spinajs/intl` is present and configured,
  command/option/argument descriptions are translated through its global `__`.
  This is optional: without intl, text is used as-is (no hard dependency).
- **Versioning** — `--version` reports the installed `@spinajs/cli` version.

## Built-in commands

| Command | Description |
| --- | --- |
| `build` | Analyzes the app and writes `app.manifest.json` (needs `@spinajs/compiler`) |
| `doctor` | Checks the manifest for wiring, routing and configuration problems (needs `@spinajs/compiler`) |
| `upgrade --to 4 [--dry-run]` | Applies the 4.0 codemods (needs `@spinajs/codemods`) |
| `manifest:diff <base> <head>` | Compares two manifests and classifies breaking changes |
| `generate:openapi` | Writes an OpenAPI 3.1 document from a manifest (needs `@spinajs/openapi`) |
| `generate:asyncapi` | Writes an AsyncAPI 3.0 document from a manifest (needs `@spinajs/asyncapi`) |
| `generate:client` | Writes a typed HTTP client from a manifest (needs `@spinajs/client`) |
| `generate:config-types` | Writes the typed `ConfigPaths` declarations (needs `@spinajs/compiler`) |
| `configuration:dump [-p, --path <path>]` | Dumps the resolved configuration (optionally a sub-path) |
| `authz:verify` | Checks the app's authorization assertions against its policy IR (needs `@spinajs/authz-verify`) |
| `authz:export` | Writes the policy IR as an OpenFGA model (needs `@spinajs/authz-ir`) |
| `authz:import <model>` | Turns an OpenFGA model into an `authz.rebac` config fragment (needs `@spinajs/authz-ir`) |

Options of every command are in the [command reference](../../docs/cli/08-command-reference.md). `@spinajs/orm-cli` adds the `migrate-*` commands and `@spinajs/http` adds `http:controllers:cache`.

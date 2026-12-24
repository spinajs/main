# `@spinajs/cli`

Builds command line tools from DI-managed classes. You declare a command with `@Command`, `@Argument` and `@Option` on a `CliCommand` subclass, and the `spinajs` bin discovers, parses and runs it on top of [commander](https://github.com/tj/commander.js) 10.

Inside a command you have the whole framework: `@Autoinject`, `@Logger`, configuration and optional `@spinajs/intl` translation.

It does **not** scaffold projects: `npm create spinajs` does that ([`create-spinajs`](../create-spinajs/README.md)). It does **not** import your command files for you unless their directory is listed in `system.dirs.cli`.

## Install

```sh
npm install @spinajs/cli
```

The package ships the `spinajs` bin (`lib/cli.js`).

## Features

| Feature | What it does |
| --- | --- |
| [Running the CLI](01-running-the-cli.md) | The `spinajs` bin: boot order, framework options, help, version, exit codes, modules it imports first (`system.cli.imports`) |
| [Commands](02-commands.md) | `CliCommand` and `@Command`: names, aliases, subcommands, how a command is resolved from DI, how to replace one, `@SystemTask` for work without a user |
| [Arguments and options](03-arguments-and-options.md) | `@Argument` and `@Option`: required, variadic, choices, parsers, env- and config-backed defaults |
| [Lifecycle hooks and commander access](04-lifecycle-hooks.md) | `onCreation`, `onPreAction`, `onPostAction`, `CliCommandHook` around every command's action, and the re-exported commander API |
| [Command discovery](05-command-discovery.md) | `system.dirs.cli`: how command files are found, and how a package ships its own commands |
| [Argv provider](06-argv-provider.md) | The `CLI_ARGV_PROVIDER` factory that hands argv to the parser; replace it for tests and custom entry points |
| [`Cli` service](07-cli-service.md) | The service that builds the command tree and runs it; subclass it, translate help text, run it from your own entry point |
| [Command reference](08-command-reference.md) | Every command this package ships (`build`, `doctor`, `upgrade`, `manifest:diff`, the generators, `configuration:dump`, `authz:verify`, `authz:export`, `authz:import`) with its options and exit codes |
| [Commands of other packages](09-commands-of-other-packages.md) | Every command and global option that other `@spinajs/*` packages add, with a link to its page |

## Recipes

Step-by-step guides for common tasks, from a first command to hooks around every command, tests and CI checks: [cli recipes](recipes/README.md).

## Quick start

```ts sample
import { Log, Logger } from '@spinajs/log';
import { Autoinject } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Argument, CliCommand, Command, Option } from '@spinajs/cli';

interface PurgeOptions {
  olderThan: number;
  dryRun?: boolean;
}

// Put this file in a directory listed in `system.dirs.cli`, then run:
//   spinajs sessions:purge web --older-than 30 --dry-run
@Command('sessions:purge', 'Deletes expired sessions of one application')
@Argument('app', true, 'application name')
@Option('-o, --older-than <days>', false, 'age in days', 14, (v) => parseInt(v, 10))
@Option('-d, --dry-run', false, 'only count the sessions')
export class PurgeSessionsCommand extends CliCommand {
  @Logger('sessions')
  protected Log: Log;

  @Autoinject()
  protected Config: Configuration;

  public async execute(app: string, options: PurgeOptions): Promise<void> {
    const store = this.Config.get<string>('session.store', 'memory');
    this.Log.info(`Purging ${app} sessions older than ${options.olderThan} days from ${store}${options.dryRun ? ' (dry run)' : ''}`);
  }
}
```

## Generating typed config paths

`spinajs generate:config-types` reads an application manifest and writes the `ConfigPaths` declarations that type `Configuration.get()` and `@Config()`.

```bash
spinajs generate:config-types --manifest app.manifest.json --out src/spinajs-config.d.ts --modules hooks
```

| Option | Default | Meaning |
| --- | --- | --- |
| `-m, --manifest <path>` | `app.manifest.json` | Manifest to read |
| `-o, --out <path>` | `src/spinajs-config.d.ts` | Declaration file to write |
| `--modules <list>` | all | Comma separated config modules to include; a name the manifest lacks is reported as a warning |

The command needs `@spinajs/compiler`, an optional peer dependency of `@spinajs/cli`; install it to use this command.

## `build`

Analyzes the application and writes its manifest.

```sh
spinajs build --tsconfig tsconfig.json --out app.manifest.json
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--tsconfig <path>` | `tsconfig.json` | Application `tsconfig`; its folder is the application root and must hold the `package.json` |
| `-o, --out <path>` | `app.manifest.json` | Manifest to write |
| `--schemas` / `--no-schemas` | `--schemas` | Derive JSON Schemas from TypeScript types, or skip derivation. Without schemas the app's socket contracts are not validated: a `require` boot fails and `prefer` warns |
| `--fail-on-warning` | off | Exit with code 1 when the analyzer reports a warning of the app |
| `--allow-no-dirs` | off | Build an app whose `system.dirs` name none of its folders. Without it that build fails. With it, nothing loads from the manifest except migrations under the default dirs: classes run only if something registers them |
| `--authz-ir <path>` | `authz.ir.json` | Policy IR written by `spinajs authz:compile`, relative to the application root. Its canonical text and SHA-256 go into the manifest's `authz` section as `ir` and `policyHash`. A missing file gives the info `AUTHZ010`; a file that is not a valid policy IR gives the warning `AUTHZ011` and is left out. Needs `@spinajs/authz-ir` |

Diagnostics are printed as `severity CODE file:line message`, followed by a summary of services, controllers, routes, models, schemas and diagnostics by severity. An analyzer error always exits with code 1; a warning does so only with `--fail-on-warning`, and only a warning of the app: one with no source, or whose source is the app or a package `spinajs.doctor.ownPackages` lists. A warning from the fragment of another installed package (`CFG010` in `@spinajs/configuration`, say) is printed with `(from package <name>)` and counted apart in the summary, as `package warning(s)`. The command reads `system.dirs` from the booted configuration. An app class that discovery would not load stays in the manifest with `mountedBy`, is not loaded from it, and gets a `CMP006` warning. When no configured dir maps into the app, the command prints `CMP007`, exits with code 1 and writes nothing. It warns with `CLI001` when the working directory is not the `tsconfig` folder. It checks the written manifest against the manifest JSON Schema, which the boot skips for a manifest whose hash matches: a manifest that fails is removed, with `CLI002` and exit code 1. The manifest reflects the config of the build's `APP_ENV`; see [The app's own classes](../manifest/05-the-apps-own-classes.md#build-with-the-config-of-the-deployment). The `summary` counts what the manifest loads, plus a `not loaded` row, and ends with the `hash` of the manifest it wrote: the value `manifest:diff` and `/telemetry/health` show. The manifest merges the fragments (`lib/manifest.fragment.json`) that the app's `@spinajs/*` dependencies ship. The command needs `@spinajs/compiler`, an optional peer dependency of `@spinajs/cli`; install it to use this command.

See [Manifest diff and CI](../manifest/diff-and-ci.md) for `manifest:diff` and a CI recipe, and [Deploying a manifest-built app](../manifest/deploying.md) for the image build.

## Related packages

- `@spinajs/di`: every command and the `Cli` service are resolved from the DI container.
- `@spinajs/configuration`: loads `system.dirs.cli`, consumes `--app`, `--env`, `--apppath` and `--config-path`, and backs `@Option({ configKey })`.
- `@spinajs/reflection`: its `@ListFromFiles` lists the command files.
- `@spinajs/log`: once it is loaded, commander errors and the bin's messages go through the framework logger.
- `@spinajs/intl`: optional; when its global `__` works, help text is translated.
- [`@spinajs/orm`](../orm/README.md): its migration commands ship in `@spinajs/orm-cli`, built on this package.

## Built-in generators

| Command | What it does |
| --- | --- |
| `generate:asyncapi` | Reads an application manifest (`--manifest`, default `app.manifest.json`) and writes an AsyncAPI 3.0 document (`--out`, default `asyncapi.json`). Also `--title`, `--doc-version` (`--version` is taken by the root command) and `--server-url`. See [`@spinajs/asyncapi`](../asyncapi/README.md). |
| `generate:client` | Reads an application manifest (`--manifest`) and writes a typed HTTP client and socket contracts (`--out`, default `src/generated/client.ts`). Also `--module` (import path of the runtime), `--no-socket` and `--check` (exit 1 when a generated file is missing or stale). Flags for the hooks, zod, models, server, mocks and MSW generators are accepted once the installed `@spinajs/client` ships them; see the [command reference](08-command-reference.md#generateclient). Needs `@spinajs/client`. See [`@spinajs/client`](../client/README.md). |
| `generate:openapi` | Reads an application manifest (`--manifest`) and writes an OpenAPI 3.1 document (`--out`, default `openapi.json`). Also `--title`, `--doc-version`, `--server-url`, `--base-path` (literal prefix) and `--route-prefix` (default: `http.controllers.route.prefix` from the configuration). Needs `@spinajs/openapi`. See [`@spinajs/openapi`](../openapi/README.md). |

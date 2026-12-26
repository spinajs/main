# `@spinajs/cli`

Build command line tools from DI-managed classes. You declare a command with `@Command`, `@Argument` and `@Option`; the `spinajs` bin finds it, parses its arguments and runs it with injection, logging and configuration at hand.

## Install

```sh
npm install @spinajs/cli
```

The package ships the `spinajs` bin (`lib/cli.js`). It installs neither `@spinajs/log`, which the example below uses, nor `@spinajs/fs` with its `fs-*` commands: add them when you need them.

## Features

### Writing and running commands

| Feature | What it does |
| --- | --- |
| [Running the CLI](01-running-the-cli.md) | Run `spinajs`: framework options, exit codes, modules to import before a command |
| [Commands](02-commands.md) | Write a command class, nest it under another one, or replace a shipped command |
| [Arguments and options](03-arguments-and-options.md) | Declare operands and flags, with choices, parsers and defaults from env or config |
| [Lifecycle hooks and commander access](04-lifecycle-hooks.md) | Write code that runs before and after a command, or around every command |
| [Command discovery](05-command-discovery.md) | List your command folders in `system.dirs.cli`; ship commands in your own package |

### Reference

| Feature | What it does |
| --- | --- |
| [Command reference](08-command-reference.md) | Look up the options and exit codes of `build`, `doctor`, the generators and the rest |
| [Commands of other packages](09-commands-of-other-packages.md) | Find the commands and global options that other `@spinajs/*` packages add |

### Extending

| Feature | What it does |
| --- | --- |
| [Argv provider](06-argv-provider.md) | Hand the parser your own arguments, from a test or a custom entry point |
| [`Cli` service](07-cli-service.md) | Translate the help text, or run the command tree from your own entry point |
| [Recipes](recipes/README.md) | Step-by-step guides, from a first command to hooks, tests and CI checks |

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

## Not in this package

It does not create projects: `npm create spinajs` does that ([`create-spinajs`](../create-spinajs/README.md)). It does not import your command files unless their directory is listed in `system.dirs.cli` ([Command discovery](05-command-discovery.md)).

## `build`

`spinajs build` analyzes the application and writes its manifest. Options, diagnostics and exit codes: [`build`](08-command-reference.md#build). A CI recipe is in [Manifest diff and CI](../manifest/diff-and-ci.md), the image build in [Deploying a manifest-built app](../manifest/deploying.md).

## Generating typed config paths

`spinajs generate:config-types` reads the manifest and writes the `ConfigPaths` declarations that type `Configuration.get()` and `@Config()`. Options: [`generate:config-types`](08-command-reference.md#generateconfig-types).

## Related packages

- [`@spinajs/di`](../di/README.md): every command and the `Cli` service are resolved from the DI container.
- [`@spinajs/configuration`](../configuration/README.md): loads `system.dirs.cli`, consumes `--app`, `--env`, `--apppath` and `--config-path`, and backs `@Option({ configKey })`.
- [`@spinajs/reflection`](../reflection/README.md): its `@ListFromFiles` lists the command files.
- [`@spinajs/log`](../log/README.md): once it is loaded, commander errors and the bin's messages go through the framework logger.
- [`@spinajs/intl`](../intl/README.md): optional; when its global `__` works, help text is translated.
- [`@spinajs/orm-cli`](../orm-cli/README.md): the migration commands, built on this package.

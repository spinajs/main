# `Cli` service

`Cli` is the `AsyncService` that does the whole job: its `resolve()` lists the command files, builds the commander program, parses argv and runs the chosen command. Resolving `Cli` from DI therefore runs the CLI. Subclass it to change translation or wrap the run, and resolve it yourself to build your own entry point.

## How it works

`DI.resolve(Cli)` calls `Cli.resolve()`:

1. `await super.resolve()`, then `await this.Listed`, and keeps its `@Command` classes as `Commands` does ([Command discovery](05-command-discovery.md)); the dropped entries are warned about when the commands are built (step 4).
2. Creates the program: name `spinajs`, description `SpinaJS command line interface`, version from `@spinajs/cli/package.json` (`0.0.0` when not found).
3. Routes commander's error output to `this.Log.error()`, or to stderr while no `Log` is registered, with `configureOutput({ writeErr })` on the program and every command; help and version still go to stdout. Adds the options of every registered [`CliCommandHook`](04-lifecycle-hooks.md#clicommandhook-wrap-the-action-of-every-command) to the program. Enables `showSuggestionAfterError` everywhere and `showHelpAfterError` on the program.
4. Builds one commander command per discovered class ([Commands](02-commands.md), [Arguments and options](03-arguments-and-options.md)), passing every description, summary and help text through `translate()`. Calls `exitOverride()` on each, so commander throws instead of calling `process.exit()`.
5. Assembles the tree by `parent`, then registers a `preSubcommand` hook on the program and every command that resolves the selected command and calls its `onCreation` ([Lifecycle hooks](04-lifecycle-hooks.md)).
6. Resolves the [argv provider](06-argv-provider.md), or filters `process.argv` when none is registered. With no command arguments it prints the help and returns. When no command was found and argv names one, it rejects with `no application found in <dir>`.
7. `await program.parseAsync(argv)`. A `CommanderError` with `exitCode` `0` (help, version) is swallowed; every other error is rethrown to the caller of `DI.resolve(Cli)`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `Cli` | Class token `Cli`; no lifetime decorator, so a singleton in the container that resolves it; resolved by type with `DI.resolve(Cli)` in the bin | `Cli` | none shipped | `DI.register(MyCli).as(Cli)` before `DI.resolve(Cli)`: in a [`system.cli.imports`](01-running-the-cli.md#configuration) module or your own entry point. Override `translate()` or wrap `resolve()` |
| Translator | Global function `globalThis.__`, installed by `@spinajs/intl` at import | none: `Cli.translate()` returns the text unchanged | `@spinajs/intl` | Install `@spinajs/intl` and resolve `Intl` before `Cli`, or override `Cli.translate()` |
| `Configuration` | `@Autoinject()` into `Cli.Configuration`; class token from `@spinajs/configuration` | `FrameworkConfiguration` (`@spinajs/configuration`) | Any registration `.as(Configuration)` | Used for `system.dirs.cli` and `@Option({ configKey })`; replace it as described in `@spinajs/configuration` |

### Members

| Member | Visibility | Use |
| --- | --- | --- |
| `resolve(): Promise<void>` | public | Builds and runs the CLI. Override and call `super.resolve()` to run code before or after the command |
| `Commands: Promise<ClassInfo<CliCommand>[]>` | public, read-only | The discovered `@Command` classes, each once, not instantiated. Read it to list commands without running one |
| `Listed: Promise<ClassInfo<CliCommand>[]>` | protected | Every class and plain function the scan of `system.dirs.cli` (or the manifest) lists, helpers and re-exports included |
| `option(o: IOption): Option` | protected | Builds the commander option of one `@Option` or hook option. Override it to change every option, for example its help text |
| `resolveCommand(type, dependencies): Promise<CliCommand>` | protected | Resolves a command's `dependencies`, then the command. Override it to prepare the container for every command |
| `commandHooks(): Promise<CliCommandHook[]>` | protected | The registered hooks, sorted by `order` |
| `translate(text?: string): string` | protected | Translates one help string; returns `''` for an empty input |
| `Log: Log` | protected | Logger named `CLI` |
| `Configuration: Configuration` | protected | Injected configuration |

### Translation

`translate()` checks `globalThis.__`. When it is a function, `translate()` returns `__(text)`; when it is missing or throws, it returns `text`. `@spinajs/intl` installs `__` at import time, but `__` throws until the `Intl` service is resolved.

- Translated: command `description`, `summary`, `helpText` entries, option and argument descriptions.
- Not translated: `usage`, aliases, flags, choices, and commander's own messages.
- The `spinajs` bin does not resolve `Intl` before `Cli` builds the tree, so help text stays untranslated there unless something earlier in the boot resolved it. To translate help, resolve `Intl` in a `Bootstrapper` that a [`system.cli.imports`](01-running-the-cli.md#configuration) module registers, or in your own entry point before `Cli`.

### `Cli`: custom implementation

Subclass `Cli` when you need to:

- translate help through something other than `@spinajs/intl`;
- run code around every command (timing, audit, telemetry), using `super.resolve()` as the run;
- list commands without running them, through `Commands`.

The program name, description and version are set inside `resolve()` and are not configurable.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Cli, CommanderError } from '@spinajs/cli';
import { Log } from '@spinajs/log';

/** Polish help texts for an internal operations tool, and one audit line per run. */
const PL: Record<string, string> = {
  'Deletes expired sessions of one application': 'Usuwa wygasłe sesje aplikacji',
  'application name': 'nazwa aplikacji',
};

export class OpsCli extends Cli {
  protected translate(text?: string): string {
    const base = super.translate(text);
    return PL[base] ?? base;
  }

  public async resolve(): Promise<void> {
    const startedAt = Date.now();
    try {
      await super.resolve();
    } finally {
      this.Log.info(`ops-cli: ${process.argv.slice(2).join(' ')} took ${Date.now() - startedAt} ms`);
    }
  }
}

export async function main(): Promise<void> {
  DI.register(OpsCli).as(Cli);

  await DI.resolve(Configuration);

  try {
    await DI.resolve(Cli); // resolves OpsCli
    await Log.flushAll();
    process.exit(process.exitCode ?? 0);
  } catch (err) {
    if (!(err instanceof CommanderError)) {
      console.error((err as Error).message);
    }
    await Log.flushAll();
    process.exit(1);
  }
}
```

## Run the CLI from your own entry point

The `spinajs` bin registers its argv provider, runs bootstrappers, resolves `Configuration`, imports the [`system.cli.imports`](01-running-the-cli.md#configuration) modules, runs the bootstrappers registered meanwhile ([Who runs bootstrappers](../di/10-service-lifecycle.md#who-runs-bootstrappers)), registers all configuration schemas again, imports the command files, runs the bootstrappers they registered and then resolves `Cli`, in that order. The second registration stops the run on a value that a module loaded after `Configuration` refuses; without it [the value is only logged](../configuration/06-schema-validation.md#schemas-stop-on-a-value-a-late-module-refuses). Your own bin does the same and decides the exit codes and the output of errors. It needs no argv provider: without one, `Cli` filters `process.argv` as the stock bin does. The import of `system.cli.imports` is part of the stock bin only; import your modules directly instead.

Write one when the tool needs its own name or exit codes. To replace `Cli` or a shipped command, a `system.cli.imports` module is enough.

```ts sample
#!/usr/bin/env node
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration, CONFIGURATION_SCHEMA, registerConfigurationSchema, type IConfigurationSchema } from '@spinajs/configuration';
import { Cli, CommanderError } from '@spinajs/cli';
import { Log } from '@spinajs/log';

/** Bin of an app that ships as `acme`: same flow as `spinajs`, a different exit code policy. */
async function acme(): Promise<void> {
  // Three times, as the spinajs bin does: modules imported by config files and by command files register bootstrappers too.
  const ran = new Set<object>();
  const runPendingBootstrappers = async () => {
    for (let found = true; found; ) {
      found = false;
      for (const b of DI.resolve(Array.ofType(Bootstrapper))) {
        if (ran.has(b.constructor)) continue;
        ran.add(b.constructor);
        found = true;
        await b.bootstrap();
      }
    }
  };

  try {
    await runPendingBootstrappers();
    await DI.resolve(Configuration);
    await runPendingBootstrappers();
    // Throws on a value refused by a module that a config file imports.
    for (const schema of DI.get(Array.ofType<IConfigurationSchema>(CONFIGURATION_SCHEMA.key)) ?? []) registerConfigurationSchema(schema);
    // Imports the command files, which register bootstrappers too.
    await Cli.prototype.Commands;
    await runPendingBootstrappers();
    await DI.resolve(Cli);
    // process.exit() drops what a log target still buffers
    await Log.flushAll();
    process.exit(process.exitCode ?? 0);
  } catch (err) {
    if (!(err instanceof CommanderError)) {
      console.error(err);
    }
    await Log.flushAll();
    process.exit(err instanceof CommanderError ? 2 : 1);
  }
}

void acme();
```

## Important behaviour

- `Cli` is a singleton: one `DI.resolve(Cli)` per container runs the CLI once. Clear the DI cache to run it again in the same process.
- `DI.register(X).as(Cli)` must happen before the first `DI.resolve(Cli)`. Under the `spinajs` bin, a `system.cli.imports` module, a command file and the bootstrappers they register all run early enough. In your own entry point a command file does so only when the entry reads `Cli.prototype.Commands` first, as the sample above does; otherwise `Cli` imports it while it is already resolving.
- Errors reach the caller of `DI.resolve(Cli)` as rejections; `Cli` never calls `process.exit()`.
- Commander's messages are logged through `Log.error()` of the `CLI` logger. With a log configuration that filters `error` for `CLI`, parse errors are silent. With no `Log` registered they go to stderr.
- `Commands` lists the files once per process for each manifest and manifest setting (`system.manifest` mode and path), not once per `Cli` instance: the cached promise is shared by every `Cli`, also after `DI.clearCache()` or with another `Configuration`. A second boot in the same process with other `system.dirs.cli` gets the first listing unless it registers a manifest of its own, see [Scan services](../reflection/03-scan-services.md#best-practices).

## Best practices

- Copy the bin's sequence (bootstrappers, configuration, bootstrappers again, schemas again, command files, bootstrappers a third time, `Cli`) in your own entry point, and add registrations before `DI.resolve(Cli)`.
- Override `translate()` and call `super.translate()` first, so `@spinajs/intl` still applies when it is configured.

## Related

- [Running the CLI](01-running-the-cli.md): the stock bin.
- [Argv provider](06-argv-provider.md): what `Cli` parses.
- [Commands](02-commands.md): how commands are resolved and replaced.
- `@spinajs/intl`: the global `__` translator.

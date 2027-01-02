# Build your own CLI entry point

Ship your app's tools as its own binary (`acme users:invite ...`) on the same command machinery as `spinajs`, with your own exit codes, translated help text and an audit line per run.

## When to use

- The app should have a named binary in its `package.json` `bin`.
- CI needs different exit codes for "bad command line" and "command failed".

You do not need one to replace `Cli` or a shipped command. Register the replacement in a module listed in [`system.cli.imports`](../01-running-the-cli.md#configuration), and the stock `spinajs` bin uses it.

## What you need

- Packages: `@spinajs/cli`, `@spinajs/di`, `@spinajs/configuration`, `@spinajs/log`
- Commands discovered through `system.dirs.cli` ([Write your first command](01-first-command.md))

## Steps

1. Subclass `Cli` when you need to change it: override `translate()` for help text and wrap `resolve()`, which builds and runs the whole CLI.
2. Write the entry: run the bootstrappers, resolve `Configuration`, run the bootstrappers that the config files registered, register the configuration schemas again, import the command files and run the bootstrappers they registered, register your replacements, then resolve `Cli`. Resolving `Cli` runs the command.
3. Map the outcome to an exit code. Errors arrive as rejections; `Cli` never calls `process.exit()` itself.

```ts sample
#!/usr/bin/env node
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration, CONFIGURATION_SCHEMA, registerConfigurationSchema, type IConfigurationSchema } from '@spinajs/configuration';
import { Cli, CommanderError } from '@spinajs/cli';
import { Log } from '@spinajs/log';

const PL: Record<string, string> = {
  'Sends invitations to new users': 'Wysyła zaproszenia do nowych użytkowników',
  'addresses to invite': 'adresy do zaproszenia',
};

/** Polish help text and one audit line per run. */
export class AcmeCli extends Cli {
  protected translate(text?: string): string {
    const base = super.translate(text);
    return PL[base] ?? base;
  }

  public async resolve(): Promise<void> {
    const startedAt = Date.now();
    try {
      await super.resolve();
    } finally {
      this.Log.info(`acme ${process.argv.slice(2).join(' ')} took ${Date.now() - startedAt} ms`);
    }
  }
}

/** Runs each registered bootstrapper once, also those another one registers. */
const ran = new Set<object>();
async function runPendingBootstrappers(): Promise<void> {
  for (let found = true; found; ) {
    found = false;
    for (const b of DI.resolve(Array.ofType(Bootstrapper))) {
      if (ran.has(b.constructor)) continue;
      ran.add(b.constructor);
      found = true;
      await b.bootstrap();
    }
  }
}

async function main(): Promise<void> {
  try {
    await runPendingBootstrappers();
    await DI.resolve(Configuration);
    await runPendingBootstrappers();
    // Throws on a value refused by a module that a config file imports.
    for (const schema of DI.get(Array.ofType<IConfigurationSchema>(CONFIGURATION_SCHEMA.key)) ?? []) registerConfigurationSchema(schema);
    // Imports the command files, which register bootstrappers too.
    await Cli.prototype.Commands;
    await runPendingBootstrappers();

    DI.register(AcmeCli).as(Cli);
    await DI.resolve(Cli);

    // process.exit() drops what a log target still buffers
    await Log.flushAll();
    process.exit(process.exitCode ?? 0);
  } catch (err) {
    if (!(err instanceof CommanderError)) {
      console.error((err as Error).message);
    }
    await Log.flushAll();
    // 2: the command line was wrong, 1: the command failed
    process.exit(err instanceof CommanderError ? 2 : 1);
  }
}

void main();
```

4. Point the `bin` of your `package.json` at the compiled file.

```json
{
  "name": "acme-app",
  "type": "module",
  "bin": {
    "acme": "./lib/bin.js"
  }
}
```

```bash
npx acme --help
npx acme users:invite ann@example.com --env production
```

## How it works

`DI.resolve(Cli)` calls `Cli.resolve()`, which imports the command folders, builds the commander program (named `spinajs`, which is not configurable), resolves the argv provider and parses. Without a registered `CLI_ARGV_PROVIDER`, it parses `process.argv` minus `--app`, `--env`, `--apppath` and `--config-path`, exactly as the stock bin does, so your entry needs no provider of its own. Help and `--version` end with a `CommanderError` whose `exitCode` is `0`, which `Cli` swallows; any other commander error and any error from a command reject the resolve. See [`Cli` service](../07-cli-service.md) and [Running the CLI](../01-running-the-cli.md#how-it-works).

## Variations

- **Replace a shipped command.** `Cli` builds the command from the discovered class's metadata but gets the instance with `DI.resolve(<discovered class>)`. Register a subclass in its place before `DI.resolve(Cli)`; keep the subclass out of the `system.dirs.cli` folders, or it becomes a second command with the same name.

  ```ts
  import { MigrateUpCommand, IMigrateUpCommandOptions, IMigrateUpResult } from '@spinajs/orm-cli';

  class AuditedMigrateUpCommand extends MigrateUpCommand {
    public async execute(options: IMigrateUpCommandOptions): Promise<IMigrateUpResult | void> {
      const result = await super.execute(options);
      this.Log.info({ user: process.env.USER ?? 'unknown' }, 'migrate-up by ${user}');
      return result;
    }
  }

  DI.register(AuditedMigrateUpCommand).as(MigrateUpCommand);
  ```

- **Translate with `@spinajs/intl`.** `Cli.translate()` calls the global `__` that `@spinajs/intl` installs, but `__` throws until the `Intl` service is resolved. Add `await DI.resolve(Intl)` before `DI.resolve(Cli)`; the stock bin does not do it by itself.
- **Fixed arguments or extra options of your own.** Register a factory with `.asToken(CLI_ARGV_PROVIDER)` that returns the argv to parse; keep the two leading entries (`node`, script). See [Argv provider](../06-argv-provider.md#argv-provider-custom-implementation).

## Pitfalls

- **Resolving `Cli` before the command files are imported.** `Cli` then imports them while it is already resolving: a bootstrapper or a `Cli` subclass that a command file registers comes too late. Read `Cli.prototype.Commands` first, as above and as the stock bin does.
- **Registering after `DI.resolve(Cli)`.** `Cli` is a singleton and the command has already run. Every registration goes before it.
- **Skipping the bootstrappers.** Packages register services in them; a command may then fail on a missing service.
- **Skipping the second schema registration.** A wrong value in the section of a module that a config file imports is then only logged, and the command starts.
- **Not exiting.** Open pools and timers keep Node alive after the command; call `process.exit()` as the stock bin does, after the command's own work is awaited.
- **Logged errors disappear.** Commander's messages go to the `CLI` logger at `error` level. A log configuration that filters `error` for `CLI` hides parse errors.

## See also

- [`Cli` service](../07-cli-service.md)
- [Argv provider](../06-argv-provider.md)
- [Commands: replace a shipped command's behaviour](../02-commands.md#clicommand-replace-a-shipped-commands-behaviour)
- [Test a command end to end](07-test-a-command.md)

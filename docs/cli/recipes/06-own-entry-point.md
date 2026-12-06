# Build your own CLI entry point

Ship your app's tools as its own binary (`acme users:invite ...`) on the same command machinery as `spinajs`, and change what the stock bin does not let you change: registrations made before the CLI runs, help text translation, an audit line per run, the exit code policy.

## When to use

- The app should have a named binary in its `package.json` `bin`.
- A shipped command must run your code while keeping its name, arguments and options.
- Help text must be translated, or every run must be timed or audited by the CLI itself.
- CI needs different exit codes for "bad command line" and "command failed".

## What you need

- Packages: `@spinajs/cli`, `@spinajs/di`, `@spinajs/configuration`, `@spinajs/log`
- Commands discovered through `system.dirs.cli` ([Write your first command](01-first-command.md))

## Steps

1. Subclass `Cli` when you need to change it: override `translate()` for help text and wrap `resolve()`, which builds and runs the whole CLI.
2. Write the entry: run the bootstrappers, resolve `Configuration`, register your replacements, then resolve `Cli`. Resolving `Cli` runs the command.
3. Map the outcome to an exit code. Errors arrive as rejections; `Cli` never calls `process.exit()` itself.

```ts sample
#!/usr/bin/env node
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Cli, CommanderError } from '@spinajs/cli';
import '@spinajs/log';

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

async function main(): Promise<void> {
  try {
    for (const b of DI.resolve(Array.ofType(Bootstrapper))) {
      await b.bootstrap();
    }
    await DI.resolve(Configuration);

    DI.register(AcmeCli).as(Cli);
    await DI.resolve(Cli);

    process.exit(process.exitCode ?? 0);
  } catch (err) {
    if (!(err instanceof CommanderError)) {
      console.error((err as Error).message);
    }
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

`DI.resolve(Cli)` calls `Cli.resolve()`, which imports the command folders, builds the commander program (named `spinajs`, which is not configurable), resolves the argv provider and parses. Without a registered `'__cli_argv_provider__'`, it parses `process.argv` minus `--app`, `--env`, `--apppath` and `--config-path`, exactly as the stock bin does, so your entry needs no provider of its own. Help and `--version` end with a `CommanderError` whose `exitCode` is `0`, which `Cli` swallows; any other commander error and any error from a command reject the resolve. See [`Cli` service](../07-cli-service.md) and [Running the CLI](../01-running-the-cli.md#how-it-works).

## Variations

- **Replace a shipped command.** `Cli` builds the command from the discovered class's metadata but gets the instance with `DI.resolve(<discovered class>)`. Register a subclass in its place before `DI.resolve(Cli)`; keep the subclass out of the `system.dirs.cli` folders, or it becomes a second command with the same name.

  ```ts
  import { MigrateUpCommand, IMigrateUpCommandOptions } from '@spinajs/orm-cli';

  class AuditedMigrateUpCommand extends MigrateUpCommand {
    public async execute(options: IMigrateUpCommandOptions): Promise<void> {
      await super.execute(options);
      console.log(`[audit] migrate-up by ${process.env.USER ?? 'unknown'}`);
    }
  }

  DI.register(AuditedMigrateUpCommand).as(MigrateUpCommand);
  ```

- **Translate with `@spinajs/intl`.** `Cli.translate()` calls the global `__` that `@spinajs/intl` installs, but `__` throws until the `Intl` service is resolved. Add `await DI.resolve(Intl)` before `DI.resolve(Cli)`; the stock bin does not, so its help stays untranslated.
- **Fixed arguments or extra options of your own.** Register a factory under `'__cli_argv_provider__'` that returns the argv to parse; keep the two leading entries (`node`, script). See [Argv provider](../06-argv-provider.md#argv-provider-custom-implementation).

## Pitfalls

- **Registering a `Cli` subclass from a command file.** The stock bin resolves `Cli` before your code can register anything, so a `Cli` replacement needs your own entry.
- **Registering after `DI.resolve(Cli)`.** `Cli` is a singleton and the command has already run. Every registration goes before it.
- **Skipping the bootstrappers.** Packages register schemas and services in them; a command may then fail on a missing service.
- **Not exiting.** Open pools and timers keep Node alive after the command; call `process.exit()` as the stock bin does, after the command's own work is awaited.
- **Logged errors disappear.** Commander's messages go to the `CLI` logger at `error` level. A log configuration that filters `error` for `CLI` hides parse errors.

## See also

- [`Cli` service](../07-cli-service.md)
- [Argv provider](../06-argv-provider.md)
- [Commands: replace a shipped command's behaviour](../02-commands.md#clicommand-replace-a-shipped-commands-behaviour)
- [Test a command end to end](07-test-a-command.md)

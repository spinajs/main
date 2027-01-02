# Group commands under a parent command

Put related commands under one name (`spinajs cache clear`, `spinajs cache stats`) and let the parent open a shared resource before any of them runs and close it afterwards.

## When to use

- An area has more than a few commands and `area:verb` names get long.
- Every command of a group needs the same setup: a connection, a lock, a timer, an audit line.

## What you need

- Packages: `@spinajs/cli`, `@spinajs/di`, `@spinajs/log`
- Command files in a discovered folder ([Write your first command](01-first-command.md))

## Steps

1. Declare the parent as a normal command. Its `execute()` runs when it is invoked without a subcommand. Set `allowExcessArguments: false`, so a mistyped subcommand is an error instead of an extra operand of the parent.
2. Override `onPreAction` and `onPostAction` on the parent. They run for the parent's own action and for every subcommand's action; `actionCommand` tells which one runs.
3. Declare each child with `parent: '<parent name>'`. The children can live in the same file or in other files of the command folders; the order does not matter.

```ts sample
import { Log, Logger } from '@spinajs/log';
import { Autoinject } from '@spinajs/di';
import { Argument, CliCommand, Command, CommanderCommand, Option } from '@spinajs/cli';

/** The shared resource: a singleton, so the parent and the subcommands get the same instance. */
export class CacheClient {
  public Connected = false;

  public async connect(): Promise<void> {
    this.Connected = true;
  }

  public async close(): Promise<void> {
    this.Connected = false;
  }

  public async keys(prefix = ''): Promise<string[]> {
    return ['user:1', 'user:2', 'order:7'].filter((k) => k.startsWith(prefix));
  }
}

@Command({
  nameAndArgs: 'cache',
  description: 'Cache maintenance',
  allowExcessArguments: false,
  helpText: [{ position: 'after', text: '\nExamples:\n  $ spinajs cache clear user:\n  $ spinajs cache stats --json' }],
})
export class CacheCommand extends CliCommand {
  @Logger('cache')
  protected Log: Log;

  @Autoinject()
  protected Cache: CacheClient;

  private startedAt = 0;

  public async onPreAction(_thisCommand: CommanderCommand, actionCommand: CommanderCommand): Promise<void> {
    this.startedAt = Date.now();
    await this.Cache.connect();
    this.Log.info(`cache ${actionCommand.name()} started`);
  }

  public async onPostAction(_thisCommand: CommanderCommand, actionCommand: CommanderCommand): Promise<void> {
    await this.Cache.close();
    this.Log.info(`cache ${actionCommand.name()} finished in ${Date.now() - this.startedAt} ms`);
  }

  public async execute(): Promise<void> {
    this.Log.info('Run `spinajs cache --help` to list cache commands.');
  }
}

// spinajs cache clear user:   or   spinajs cache flush user:
@Command({ nameAndArgs: 'clear', description: 'Deletes cache keys', parent: 'cache', aliases: ['flush'] })
@Argument('prefix', false, 'only keys that start with this prefix')
export class CacheClearCommand extends CliCommand {
  @Logger('cache')
  protected Log: Log;

  @Autoinject()
  protected Cache: CacheClient;

  public async execute(prefix: string | undefined): Promise<void> {
    const keys = await this.Cache.keys(prefix);
    this.Log.info({ keys: keys.length, connected: this.Cache.Connected }, 'deleted ${keys} keys (connected: ${connected})');
  }
}

// spinajs cache stats --json
@Command({ nameAndArgs: 'stats', description: 'Prints cache statistics', parent: 'cache' })
@Option('--json', false, 'print one JSON object')
export class CacheStatsCommand extends CliCommand {
  @Logger('cache')
  protected Log: Log;

  @Autoinject()
  protected Cache: CacheClient;

  public async execute(options: { json?: boolean }): Promise<void> {
    const count = (await this.Cache.keys()).length;
    if (options.json) {
      // read by a program, so it goes past the log
      process.stdout.write(`${JSON.stringify({ keys: count })}\n`);
      return;
    }
    this.Log.info({ keys: count }, '${keys} keys');
  }
}
```

```bash
npx spinajs cache --help
npx spinajs cache clear user:
npx spinajs cache flush
npx spinajs cache stats --json
```

## How it works

`Cli` builds every command first, then attaches each child to the command whose name (the first token of `nameAndArgs`) matches its `parent`. When commander selects a subcommand, the commands on the path are resolved from DI, once each, and their hooks run in this order for `spinajs cache clear`:

```
cache.onCreation(cache) -> clear.onCreation(clear)
cache.onPreAction(cache, clear) -> clear.onPreAction(clear, clear)
clear.execute(...)
clear.onPostAction(clear, clear) -> cache.onPostAction(cache, clear)
```

Commands outside the path are never resolved. Nesting is unlimited: a child can be the parent of another command. See [Subcommands](../02-commands.md#subcommands) and [Lifecycle hooks](../04-lifecycle-hooks.md#how-it-works).

## Variations

- **Default subcommand.** `opts: { isDefault: true }` on a child runs it when the parent is invoked without a subcommand.
- **Hidden command.** `opts: { hidden: true }` keeps a command out of the help list; it still runs.
- **Short list entries.** `summary` sets the text shown in the parent's command list, `description` the text of the command's own help.
- **Same option name on parent and child.** Set `enablePositionalOptions: true` on the parent; options are then parsed per command level.
- **Wrap every command, not only a group.** A [`CliCommandHook`](04-wrap-every-command.md) runs around the action of every command of every package.

## Pitfalls

- **`onPostAction` does not run when `execute()` throws.** Commander stops at the rejection. Release what must always be released in `try`/`finally` inside `execute()`.
- **`parent` matches the name, never an alias.** A `parent` that matches no command logs `Parent command ... not found; registering at top level`.
- **A parent needs `execute()`.** It is abstract on `CliCommand`.
- **Typos run the parent.** Without `allowExcessArguments: false`, `spinajs cache claer` runs `cache`'s `execute()` with `claer` as an extra operand, because commander 10 accepts excess operands.

## See also

- [Commands](../02-commands.md)
- [Lifecycle hooks and commander access](../04-lifecycle-hooks.md)
- [Add an option to every command](04-wrap-every-command.md)

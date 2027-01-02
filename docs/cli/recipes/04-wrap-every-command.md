# Add an option to every command

Give every `spinajs` command, yours and those shipped by packages, the same extra option and run each command's action inside your own code: a trace id, a timer, an audit line, a scope that the command's services can read.

## When to use

- Every command should accept the same flag (`--trace <id>`, `--timing`) without each command declaring it.
- Code must run *around* the action, for example an `AsyncLocalStorage` scope that services read while `execute()` runs.
- You need the same wrapper for commands you did not write, such as `migrate-up` from `@spinajs/orm-cli`.

## What you need

- Packages: `@spinajs/cli`, `@spinajs/di`
- A file in a folder listed in `system.dirs.cli` ([Command discovery](../05-command-discovery.md)); the CLI imports it together with the commands

## Steps

1. Extend `CliCommandHook` and register the class with `@Injectable(CliCommandHook)`.
2. Return the options it adds from `options()`. They are added to the program, so they are accepted before and after the command name.
3. Implement `aroundExecute(command, next)`. Call `next()` to run the command's action and return its result. `command.name` is the command's name and `command.options` its parsed options, your hook's options included.

```ts sample
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Log, Logger } from '@spinajs/log';
import { Injectable } from '@spinajs/di';
import { CliCommand, CliCommandHook, Command } from '@spinajs/cli';
import type { CliHookCommand, IOption } from '@spinajs/cli';

export interface RunContext {
  traceId: string;
  command: string;
}

const runs = new AsyncLocalStorage<RunContext>();

/** What services call while a command runs. */
export function currentRun(): RunContext | undefined {
  return runs.getStore();
}

@Injectable(CliCommandHook)
export class TraceHook extends CliCommandHook {
  @Logger('trace')
  protected Log: Log;

  public override options(): readonly IOption[] {
    return [
      { flags: '--trace <id>', description: 'trace id of this run; a new one when omitted' },
      { flags: '--timing', description: 'print how long the command took' },
    ];
  }

  public async aroundExecute<T>(command: CliHookCommand, next: () => Promise<T>): Promise<T> {
    const traceId = typeof command.options.trace === 'string' ? command.options.trace : randomUUID();
    const started = Date.now();
    try {
      return await runs.run({ traceId, command: command.name }, next);
    } finally {
      if (command.options.timing === true) {
        this.Log.info({ command: command.name, traceId, ms: Date.now() - started }, '${command} [${traceId}]: ${ms} ms');
      }
    }
  }
}

// Any command, in any file, sees the scope without knowing about the hook.
@Command('reports:send', 'Sends the daily reports')
export class SendReportsCommand extends CliCommand {
  @Logger('reports')
  protected Log: Log;

  public async execute(): Promise<void> {
    this.Log.info({ traceId: currentRun()?.traceId }, 'sending reports, trace ${traceId}');
  }
}
```

```bash
npx spinajs reports:send --timing
npx spinajs --trace 7f3c reports:send
npx spinajs migrate-up --trace deploy-42 --timing
```

## How it works

1. `Cli` imports the command folders, then resolves `Array.ofType(CliCommandHook)` once per run and sorts the hooks by `order`.
2. It adds each hook's `options()` to the program. Commander parses them like any option: `choices`, `parser`, `env` and the other `IOption` fields work.
3. When a command's action runs, `Cli` merges the command's options with those of the commands above it, sets every hook option to the program's value, and calls the hooks as a chain: the lowest `order` is outermost, and the innermost `next()` calls `execute()`.
4. `onPreAction` and `onPostAction` run outside the chain: before and after the action. That is why a scope opened there does not reach `execute()`, and why a hook is the place for it.

See [`CliCommandHook`](../04-lifecycle-hooks.md#clicommandhook-wrap-the-action-of-every-command).

## Variations

- **Run inside another hook.** `order` defaults to `0`; a lower value is further out. `@spinajs/tenancy`'s hook has order `-100`, so a hook with the default order runs inside the tenant scope that `--tenant <id>` opens. Set `public override readonly order: number = -200` to run outside it. See [Tenancy CLI](../../tenancy/07-cli.md).
- **Refuse a run.** Throw from `aroundExecute` before calling `next()`, for example when `--trace` has the wrong format. The command does not run and the bin exits with `-1`.
- **Validate the hook's option.** Give the option a `parser` that throws `InvalidArgumentError`; the error is reported while the command line is parsed.

## Pitfalls

- **A command option with the same name never gets a value.** The program owns hook options. Pick names commands do not use.
- **The hook file is not imported.** A hook outside the `system.dirs.cli` folders, or in a module nothing imports, is never registered, and its options are unknown.
- **Forgetting to return `next()`'s result**, or calling it twice. Call it exactly once and return what it returns.
- **Expecting the hook when resolution fails.** A command that cannot be resolved from DI fails before any hook runs.

## See also

- [Lifecycle hooks and commander access](../04-lifecycle-hooks.md)
- [Group commands under a parent command](03-command-groups.md)
- [Tenancy CLI](../../tenancy/07-cli.md)

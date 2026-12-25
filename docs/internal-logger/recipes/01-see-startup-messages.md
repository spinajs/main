# See the framework's startup messages, even when boot fails

`@spinajs/configuration` logs while it loads: which files it reads, which protocols it registers, which keys it drops or refuses. It logs through `InternalLogger`, because `@spinajs/log` cannot run before configuration exists. This recipe gets those messages into your log targets after a good boot, and onto the console after a failed one.

## When to use

- Your app has its own entry point (a server, a worker, a script) instead of the `spinajs` CLI.
- A config value is missing or wrong at run time, and you want the configuration's own report of what it loaded.
- The app fails to start on invalid configuration, and the error alone does not tell you which file or key caused it.

## What you need

- Packages: `@spinajs/di`, `@spinajs/configuration`, `@spinajs/log`. `@spinajs/internal-logger` comes with `@spinajs/configuration`; you do not call it in this recipe.
- An app config directory with a `logger` section, as in [Send logs to different places per environment](../../log/recipes/02-route-logs-per-environment.md).

## Steps

1. Import `@spinajs/log` in the entry module. Its import registers the `__log__` sink that `InternalLogger` forwards to; without it every startup message stays buffered.
2. Run every bootstrapper before resolving `Configuration`. `InternalLogger` is one of them: its `bootstrap()` waits for `Configuration` and then flushes the buffered messages to the logger named in each entry.
3. Resolve `Configuration`. When it fails, set `process.exitCode` and return instead of calling `process.exit()`. Node then empties the event loop, fires `beforeExit`, and `InternalLogger` prints every message still buffered.

```ts sample
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Log } from '@spinajs/log';

async function main(): Promise<void> {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }

  try {
    await DI.resolve(Configuration);
  } catch (err) {
    console.error((err as Error).message);
    // process.exit() would skip `beforeExit`, and with it the dump of the buffered startup messages.
    process.exitCode = 1;
    return;
  }

  const log = DI.resolve(Log, ['app']);
  log.info('Configuration loaded, starting');
}

void main();
```

4. Route the `Configuration` logger. Its messages go through your `logger.rules` like any other logger. A rule at `trace` shows every file the configuration tries to load; put it before the catch-all `*` rule.

```js title="config/logger.js"
export default {
  logger: {
    targets: [{ name: 'Console', type: 'ConsoleTarget' }],
    rules: [
      { name: 'Configuration', level: 'trace', target: 'Console', final: true },
      { name: '*', level: 'info', target: 'Console' },
    ],
  },
};
```

After a good boot the console shows lines such as `App base dir is ...`, `APP_ENV set to development` and `Trying to load file .../config/logger.js`, all logged before the logger existed. After a failed boot it shows the error message, then each buffered entry as `<time> <level> <message> <error message> (<logger>)`, colored by level. When the schema check refuses the configuration, the order is reversed: the entries come first. With an invalid rule level, for example, the last entry is:

```text
ERROR Invalid configuration at logger.rules.1.level ( schema spinajs/log.configuration.schema.json ): "must be equal to one of the allowed values"  (Configuration)
```

## How it works

```mermaid
sequenceDiagram
  participant E as Entry
  participant IL as InternalLogger
  participant C as Configuration
  participant L as Log (__log__)
  E->>IL: bootstrap()
  E->>C: resolve
  C->>IL: info / warn / error (buffered)
  alt Configuration resolved
    IL->>L: flush buffered entries
  else resolve failed
    Note over IL: entries stay buffered
    IL->>IL: beforeExit prints them to the console
  end
```

- `InternalLogger.writeLogEntry()` buffers every entry until `Configuration` is resolved and `__log__` returns a logger. See [Logging API](../01-logging-api.md#how-it-works).
- `bootstrap()` flushes on the `di.resolved.Configuration` event and registers the `beforeExit` dump. See [Buffer flush and exit dump](../02-buffer-flush-and-exit-dump.md#how-it-works).
- The flush hands each entry to `@spinajs/log` under its own logger name, so your rules and targets apply to it as to any entry. See [Log sink](../04-log-sink.md#shipped-sinks).

## Variations

- **Log from your own pre-boot code.** A custom configuration source runs before `@spinajs/log` can. Log through `InternalLogger` with a logger name of your own; its messages join the same buffer, flush and exit dump, and a rule with that name routes them.

  ```ts sample
  import { InternalLogger } from '@spinajs/internal-logger';

  export function reportUnreachableVault(url: string, error: Error): void {
    InternalLogger.error({ url, error }, 'Secrets vault at ${url} is unreachable, using file values', 'VaultConfigSource');
  }
  ```

- **Send leftovers to stderr only.** Replace the bootstrapper with a subclass that maps every level to `console.error`, so a tool's `stdout` stays machine-readable. See [Bootstrapper: custom implementation](../02-buffer-flush-and-exit-dump.md#bootstrapper-custom-implementation).
- **Assert on startup warnings in a test.** Register a recording `__log__` sink and read what the configuration logged. See [Capture configuration messages in a test](../04-log-sink.md#capture-configuration-messages-in-a-test).

## Pitfalls

- **`process.exit()` in the failure path.** The exit dump runs on `beforeExit`, which an explicit exit, a signal or an uncaught exception skip. The stock `spinajs` CLI calls `process.exit(-1)` after a failed boot, so there you get the error message but not the buffered entries. A boot the schema check refuses is the exception: it calls `InternalLogger.flush()` before the resolve rejects, so its buffered entries, the violations included, are printed anyway.
- **Skipping the bootstrappers.** Without `InternalLogger.bootstrap()` nothing flushes and nothing prints on exit: the startup messages are lost silently.
- **No `@spinajs/log` import.** Entries logged after `Configuration` resolves have no `__log__` logger to go to. They stay buffered and appear only in the exit dump.
- **Rules match the name exactly as logged.** The "Configuration for ... not exists" warning uses the lower-case `configuration` logger. Add `{ name: 'configuration', ... }` next to the `Configuration` rule to see it too.
- **A narrow catch-all hides them.** With `{ name: '*', level: 'info' }` and no `Configuration` rule, the `trace` file-loading lines are dropped.

## See also

- [Buffer flush and exit dump](../02-buffer-flush-and-exit-dump.md)
- [Logging API](../01-logging-api.md)
- [Build your own CLI entry point](../../cli/recipes/06-own-entry-point.md)
- [Bootstrap flushing and shutdown in `@spinajs/log`](../../log/14-bootstrap-flushing-and-shutdown.md)
- [Configuration and rules in `@spinajs/log`](../../log/02-configuration-and-rules.md)

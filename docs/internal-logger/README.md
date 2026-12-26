# `@spinajs/internal-logger`

A logger for framework packages that run before the real logger exists. `InternalLogger` buffers messages until `Configuration` is resolved, then forwards them to the registered logger. When the configuration is refused, or Node is about to exit, the rest of the buffer goes to the console.

## Install

```sh
npm install @spinajs/internal-logger
```

It does not depend on `@spinajs/log`. The app installs that package to get the messages in its log targets.

## Features

| Feature | What it does |
| --- | --- |
| [Logging API](01-logging-api.md) | Log a message, an error or fields from code that runs before `@spinajs/log` is ready |
| [Buffer flush and exit dump](02-buffer-flush-and-exit-dump.md) | Deliver or print the buffered messages; needs the bootstrappers to run |
| [Logger proxy](03-logger-proxy.md) | Get a `Log` object that works before the real logger is registered |
| [Log sink (`__log__`)](04-log-sink.md) | Write your own destination for the messages, in place of `@spinajs/log` |
| [Recipes](recipes/README.md) | A guide to the framework's startup messages, also after a failed boot |

## Quick start

```ts sample
import { InternalLogger } from '@spinajs/internal-logger';

export function loadPluginManifest(path: string, manifest: { name?: string }): boolean {
  if (!manifest.name) {
    InternalLogger.warn({ path }, 'Plugin manifest ${path} has no name, skipping it', 'PluginLoader');
    return false;
  }

  InternalLogger.info({ path, plugin: manifest.name }, 'Loaded plugin ${plugin} from ${path}', 'PluginLoader');
  return true;
}
```

Before `Configuration` is resolved both calls only fill the buffer. After it resolves, and with `@spinajs/log` imported, they reach the `PluginLoader` logger and its targets. The buffered ones follow when the app [runs its bootstrappers](02-buffer-flush-and-exit-dump.md).

## Not in this package

It is not an application logger: it has no targets, rules or level filter of its own. Application code uses [`@spinajs/log`](../log/README.md). This package lets `@spinajs/configuration` and its sources log without an import of `@spinajs/log`, which depends on the configuration.

## Extension points at a glance

| Service | DI token and lifetime | Default implementation | How to replace or extend |
| --- | --- | --- | --- |
| `InternalLogger` bootstrapper | `Bootstrapper` list and `InternalLogger`; singleton | `InternalLogger` | Subclass with `@Injectable(Bootstrapper)`, `DI.unregister(InternalLogger)`. See [Buffer flush and exit dump](02-buffer-flush-and-exit-dump.md#services-and-extension-points) |
| `InternalLoggerProxy` | `InternalLoggerProxy`; new instance per resolve | `InternalLoggerProxy` | `DI.register(MyProxy).as(InternalLoggerProxy)`. See [Logger proxy](03-logger-proxy.md#services-and-extension-points) |
| `__log__` sink | Token `LOG` of `@spinajs/log-common`, name `__log__`; factory, called on every resolve | Registered by `@spinajs/log` or `@spinajs/electron` | `DI.register((container, name) => ...).asToken(LOG)`. See [Log sink](04-log-sink.md#services-and-extension-points) |

## Related packages

- [`@spinajs/configuration`](../configuration/README.md): the main user; its resolution gates the buffer flush.
- [`@spinajs/configuration-common`](../configuration-common/README.md): defines the `Configuration` token and the `format()` used for the exit dump.
- [`@spinajs/di`](../di/README.md): registration, `Bootstrapper`, factories and the `di.resolved.*` event this package relies on.
- [`@spinajs/cli`](../cli/README.md): falls back to `InternalLoggerProxy` when no `Log` is registered.
- [`@spinajs/configuration-aws-secretmanager-protocol`](../configuration-aws-secretmanager-protocol/README.md): logs protocol warnings and AWS SDK output through `InternalLogger`.
- [`@spinajs/log`](../log/README.md): registers the `__log__` factory that delivers entries to targets, and uses `InternalLoggerProxy` before boot.
- [`@spinajs/log-common`](../log-common/README.md): the `Log` base class, `LogLevel`, `ILogEntry` and `createLogMessageObject()`.

# `@spinajs/log`

The SpinaJS logging service. You resolve a named `Log`, call a level method, and the `logger` configuration routes the entry through filters to targets: console, NDJSON, rotating files, an in-memory ring, wrapper targets, or your own.

## Install

```sh
npm install @spinajs/log
```

Import it once for its side effects: the import registers the `Log` factory, every built-in target, filter and archive strategy, and the `LogBotstrapper`.

## Features

### Logging and routing

| Feature | What it does |
| --- | --- |
| [Logging API](01-logging-api.md) | Get a logger by name and log a message, an error or an object of fields |
| [Configuration and rules](02-configuration-and-rules.md) | Choose which loggers and levels reach which targets |
| [Layouts](03-layouts.md) | Set the line format of console and file targets; add your own variables |
| [Structured logging and serializers](11-structured-logging-and-serializers.md) | Log fields and errors as JSON data; add your own serializer for a field |
| [Async context and tracing](12-async-context-and-tracing.md) | Put a request or job id on each line logged inside it; needs the log bootstrapper |

### Targets

| Feature | What it does |
| --- | --- |
| [Console, JSON and memory targets](04-console-json-memory-targets.md) | Write to the console, to stdout as JSON lines, to memory, or discard entries |
| [File target](05-file-target.md) | Write text or JSON lines to a file, in batches, through an `@spinajs/fs` provider |
| [File rotation and retention](06-file-rotation-and-retention.md) | Rotate log files by size or on a schedule, zip them and delete old ones |
| [Wrapper targets](07-wrapper-targets.md) | Send entries to several targets, flush on errors, retry, or fall back to another |
| [Custom targets](08-custom-targets.md) | Write your own target, or change how a file target formats its lines |

### Filters and performance

| Feature | What it does |
| --- | --- |
| [Filters](09-filters.md) | Drop, limit or collapse entries, for every logger or for one target |
| [Custom filters](10-custom-filters.md) | Write a filter that drops or changes entries, for example to hide secrets |
| [Performance measurement](15-performance-measurement.md) | Time code, and log it when it fails or passes the threshold you set |
| [Custom perf sinks](16-custom-perf-sinks.md) | Write a sink that sends measurements to another system |

### Runtime

| Feature | What it does |
| --- | --- |
| [Runtime targets and levels](13-runtime-targets-and-levels.md) | Attach a target to one logger, or change its level, while the app runs |
| [Bootstrap, flushing and shutdown](14-bootstrap-flushing-and-shutdown.md) | Run the startup hook, flush entries before exit, and handle uncaught errors |
| [Replacing the logger](17-replacing-the-logger.md) | Write your own logger class, or change how loggers are created and cached |
| [Browser build](18-browser-build.md) | Log in the browser: levels survive a reload, file targets are left out |
| [Recipes](recipes/README.md) | Step-by-step guides, from rotating files and request ids to alerts and log tests |

## Quick start

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Log } from '@spinajs/log';

export async function startCheckout(orderId: number, userId: string): Promise<void> {
  await DI.resolve(Configuration);

  const log = DI.resolve(Log, ['checkout']);

  log.info('checkout started');
  log.info('order %d opened', orderId);
  log.info({ orderId, userId }, 'order ${orderId} opened by ${userId}');

  try {
    throw new Error('payment gateway timeout');
  } catch (err) {
    log.error(err as Error, 'order %d failed', orderId);
  }
}
```

With no `logger.targets` and `logger.rules` configured, every level of every logger goes to a colored console.

## Not in this package

It does not ship network targets: Grafana Loki is [`@spinajs/log-source-graphana-loki`](../log-source-graphana-loki/README.md) and OTLP is [`@spinajs/log-otlp`](../log-otlp/README.md). It does not export metrics: [`@spinajs/telemetry`](../telemetry/README.md) has the Prometheus sink.

## Extension points at a glance

| Extension point | DI token and lifetime | Default | Page |
| --- | --- | --- | --- |
| Logger implementation | `LOG_IMPLEMENTATION` (`'__logImplementation__'`), `@NewInstance()`, cached per name in `Log.Loggers` | `FrameworkLogger` | [Replacing the logger](17-replacing-the-logger.md) |
| Logger factory | `Log` and `LOG` (`'__log__'`), factory function | `logFactoryFunction` in `log.ts` | [Replacing the logger](17-replacing-the-logger.md#replacing-the-factory) |
| Log target | string `type` from config (`@Injectable('<type>')`); lifetime set by the class | `ConsoleTarget` | [Custom targets](08-custom-targets.md) |
| File entry format | subclass of `FileTarget`, `@PerInstanceCheck()` | `FileTarget.formatEntry()` renders the layout | [Custom targets](08-custom-targets.md#extending-filetarget-change-only-the-line-format) |
| Log filter | string `type` from config (`@Injectable('<type>')`), `@NewInstance()` | none | [Custom filters](10-custom-filters.md) |
| Rotation strategy | `LogArchiveStrategy`, `@NewInstance()`, picked by class name | `SizeLogArchiveStrategy` | [File rotation and retention](06-file-rotation-and-retention.md) |
| Retention strategy | `LogRetentionStrategy`, `@NewInstance()`, list picked by class names | `CountLogRetentionStrategy` | [File rotation and retention](06-file-rotation-and-retention.md) |
| Archive service | `LogArchiveService`, `@NewInstance()` | `LogArchiveService` | [File rotation and retention](06-file-rotation-and-retention.md#replacing-logarchiveservice) |
| Perf sink | `PerfSink`, resolved as `Array.ofType(PerfSink)` | `LogMetricSink` (singleton) | [Custom perf sinks](16-custom-perf-sinks.md) |
| Field serializer | `registerSerializer(field, fn)`, module-level map | `error` → `serializeError` | [Structured logging and serializers](11-structured-logging-and-serializers.md#custom-serializers) |
| Ambient context provider | `setLogContextProvider(fn)`, module-level function | `scalarContext(LogContext.active())` plus the ids of the active span | [Async context and tracing](12-async-context-and-tracing.md#replacing-the-context-provider) |
| Perf scope backend | `setPerfScopeBackend(backend)`, module-level object | reads `perf` from `LogContext` | [Performance measurement](15-performance-measurement.md#perf-scope-backend) |
| Startup hook | `Bootstrapper`, list resolved with `Array.ofType(Bootstrapper)` | `LogBotstrapper` | [Bootstrap, flushing and shutdown](14-bootstrap-flushing-and-shutdown.md) |
| Layout variable | `ConfigVariable` (`@spinajs/configuration-common`) | `datetime`, `date`, `time`, ... | [Layouts](03-layouts.md#custom-layout-variables) |

## Related packages

- [`@spinajs/di`](../di/README.md): resolves loggers, targets, filters, strategies and sinks by name or base class.
- [`@spinajs/configuration`](../configuration/README.md): supplies the `logger.*` keys and validates them against the package schema.
- [`@spinajs/configuration-common`](../configuration-common/README.md): `format()` renders layouts and file paths; its `ConfigVariable`s are the layout variables.
- [`@spinajs/fs`](../fs/README.md): storage behind `FileTarget` and its archives.
- [`@spinajs/electron`](../electron/README.md): replaces the logger implementation in the renderer process.
- [`@spinajs/log-common`](../log-common/README.md): the contracts this package implements and re-exports: `Log`, `LogTarget`, `LogFilter`, `PerfSink`, `BatchQueue` and the serializers.
- [`@spinajs/internal-logger`](../internal-logger/README.md): buffers log calls made before configuration resolves, then replays them here.
- [`@spinajs/log-source-graphana-loki`](../log-source-graphana-loki/README.md), [`@spinajs/log-otlp`](../log-otlp/README.md): network targets (`GraphanaLogTarget`, `OtlpLogTarget`).
- [`@spinajs/telemetry`](../telemetry/README.md): `PromMetricSink` and `InMemoryPerfSink`, two more `PerfSink`s.
- [`@spinajs/http`](../http/README.md): runs each action inside the `AsyncLocalStorage` that `LogContext` reads, and seeds `traceId` / `spanId`.

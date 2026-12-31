# `@spinajs/log-common`

The shared contracts of the SpinaJS logging stack, for Node and the browser: the `Log` and `LogTarget` base classes, log levels, entries, filters, serializers, a batch queue and the `Perf` facade. Use it to write a target, filter, logger or perf sink without a dependency on `@spinajs/log`.

## Install

```sh
npm install @spinajs/log-common
```

## Features

### Contracts

| Feature | What it does |
| --- | --- |
| [Logger contract](01-logger-contract.md) | Get a named logger, which needs `@spinajs/log`, or write your own `Log` class |
| [Log levels](02-log-levels.md) | Map levels to names and OpenTelemetry severity; change a logger's level at run time |
| [Log entries and message templates](03-log-entries.md) | Build a log entry, and render `${field}` messages with escaped values |
| [Ambient log context](04-ambient-log-context.md) | Write a function that adds fields, such as a request id, to each entry |
| [Serializers](05-serializers.md) | Turn errors into plain records; add your own serializer to mask or reshape a field |

### Targets and performance

| Feature | What it does |
| --- | --- |
| [Log targets](06-log-targets.md) | Write your own target and choose its lifetime; look up the target and rule options |
| [Log filters](07-log-filters.md) | Write a filter that keeps, changes or drops entries, or use the one for repeats |
| [Batch queue](08-batch-queue.md) | Collect entries in your own target and write them in batches, with a cap on memory |
| [Perf instrumentation](09-perf-instrumentation.md) | Time code and count events, and write a sink that receives the measurements |
| [Recipes](recipes/README.md) | Step-by-step guides: log from a library, and package a target that apps enable by name |

## Quick start

Write a target, resolve it the way `@spinajs/log` does (by its DI name, with its config entry), and hand it an entry.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { createLogMessageObject, ICommonTargetOptions, ILogEntry, LogLevel, LogTarget } from '@spinajs/log-common';

@Injectable('AuditTrailTarget')
class AuditTrailTarget extends LogTarget<ICommonTargetOptions> {
  public readonly Lines: string[] = [];

  public write(entry: ILogEntry): void {
    if (!this.Options.enabled) return;
    this.Lines.push(`${entry.Variables.level} ${entry.Variables.logger}: ${entry.Variables.message}`);
  }
}

const target = DI.resolve<AuditTrailTarget>('AuditTrailTarget', [{ name: 'audit', type: 'AuditTrailTarget' }]);
target.write(createLogMessageObject('User %s signed in', '', LogLevel.Info, 'auth', {}, 'u-42'));

console.log(target.Lines); // [ 'INFO auth: User u-42 signed in' ]
```

## Not in this package

It does not route, configure or write logs by itself. Rules, configuration, the shipped targets and `FrameworkLogger` are in [`@spinajs/log`](../log/README.md), which re-exports everything from here. While nothing is registered for `Log` in DI, a `@Logger()` property is silent, and `DI.resolve(Log)` gives a bare object without the level methods, so the first call on it throws.

## Extension points at a glance

| Extension point | How you plug in | Page |
| --- | --- | --- |
| `Log` | `DI.register(factory).as(Log)` | [Logger contract](01-logger-contract.md#log-custom-implementation) |
| `LOG`, `LOG_IMPLEMENTATION` | Typed tokens of the logger factory and of the class it builds: `DI.register(MyLogger).asToken(LOG_IMPLEMENTATION)` | [Logger contract](01-logger-contract.md#tokens) |
| `LogTarget` | `@Injectable('<TypeName>')`, referenced by `type` in config | [Log targets](06-log-targets.md#logtarget-custom-implementation) |
| `LogFilter` | `@Injectable('<TypeName>')` + `@NewInstance()`, referenced by `type` | [Log filters](07-log-filters.md#logfilter-custom-implementation) |
| `WhenRepeatedFilter` | Subclass, override `keyOf()` | [Log filters](07-log-filters.md#whenrepeatedfilter-extending-it) |
| Field serializers | `registerSerializer(field, fn)` | [Serializers](05-serializers.md#custom-serializer) |
| Ambient context | `setLogContextProvider(fn)` | [Ambient log context](04-ambient-log-context.md#custom-provider) |
| `PerfSink` | `@Injectable(PerfSink)` | [Perf instrumentation](09-perf-instrumentation.md#perfsink-custom-implementation) |
| Perf scope backend | `setPerfScopeBackend(backend)` | [Perf instrumentation](09-perf-instrumentation.md#perf-scope-backend-custom-implementation) |
| `BatchQueue` hooks | `onFlush`, `onOverflow`, `requeueFront()` | [Batch queue](08-batch-queue.md#using-it-in-a-custom-target) |

## Related packages

- [`@spinajs/log`](../log/README.md): the implementation. `FrameworkLogger`, rules, config, the console, file, JSON and memory targets, wrapper targets, filters and `LogMetricSink`.
- [`@spinajs/di`](../di/README.md): every extension point here is a DI registration; see [lifetimes](../di/04-lifetimes.md) and [factories](../di/08-factories.md).
- [`@spinajs/configuration-common`](../configuration-common/README.md): `format()` renders target layouts; [built-in variables](../configuration-common/02-built-in-variables.md) such as `${datetime}`.
- [`@spinajs/internal-logger`](../internal-logger/README.md): a `Log` subclass that buffers entries until the configuration module is ready.
- [`@spinajs/log-otlp`](../log-otlp/README.md) and [`@spinajs/log-source-graphana-loki`](../log-source-graphana-loki/README.md): `LogTarget` implementations built on `BatchQueue` and `OnDropped`.
- [`@spinajs/telemetry`](../telemetry/README.md): `PerfSink` implementations (`InMemoryPerfSink`, `PromMetricSink`).

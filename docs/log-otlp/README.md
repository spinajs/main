# `@spinajs/log-otlp`

A `@spinajs/log` target that exports log entries to any OTLP/HTTP receiver (the OpenTelemetry Collector, Grafana via OTel, Datadog, and others). It sends entries in batches, maps each one to an OTLP `LogRecord` and retries transient failures.

## Install

```sh
npm install @spinajs/log-otlp
```

Importing the package registers `OtlpLogTarget` in DI under the name `"OtlpLogTarget"`. A logger target with `type: "OtlpLogTarget"` then resolves it.

## Features

| Feature | What it does |
| --- | --- |
| [OTLP log target](01-otlp-log-target.md) | Send log entries to a receiver: set its URL, headers, resource and buffer sizes |
| [OTLP log record mapping](02-otlp-log-record-mapping.md) | Look up which OTLP field holds the level, message, error, trace ids or your own fields |
| [Delivery, retry and buffering](03-delivery-retry-and-buffering.md) | See when a batch is sent, retried, kept or dropped, and choose a buffer size |
| [Drop hook and fallback targets](04-drop-hook-and-fallback.md) | Keep the entries the target gives up on, in a local file or with your own handler |
| [Extending the OTLP target](05-extending-the-otlp-target.md) | Write a subclass that redacts entries, retries differently or adds a fresh token |
| [Building your own OTLP exporter](06-building-your-own-otlp-exporter.md) | Write a target with another transport on the exported mapping and retry helpers |
| [Recipes](recipes/README.md) | Step-by-step guides: a Collector with trace ids, a hosted backend with an API key |

## Quick start

Send every log entry at `info` or above to a local OpenTelemetry Collector. This object is the `logger` section of your configuration.

```ts sample
import '@spinajs/log-otlp';

export const logger = {
  targets: [
    { name: 'Console', type: 'ConsoleTarget' },
    {
      name: 'Otlp',
      type: 'OtlpLogTarget',
      options: {
        endpoint: 'http://localhost:4318',
        headers: { Authorization: 'Bearer <collector-token>' },
        resource: { 'service.name': 'billing-api', 'deployment.environment': 'production' },
      },
    },
  ],
  rules: [
    { name: 'LogOtlpTarget', level: 'warn', target: 'Console', final: true },
    { name: '*', level: 'info', target: ['Console', 'Otlp'] },
  ],
};
```

The first rule sends the target's own diagnostic logger (`LogOtlpTarget`) to the console only; the OTLP target never exports it. See [Important behaviour](01-otlp-log-target.md#important-behaviour).

## Not in this package

It exports logs only: [`@spinajs/telemetry-otel`](../telemetry-otel/README.md) exports traces. It sends OTLP/HTTP with a JSON body, not OTLP/gRPC and not OTLP/HTTP with protobuf.

## Related packages

- [`@spinajs/log`](../log/README.md): loggers, rules, the target contract, `FallbackGroupTarget` and `BatchQueue`.
- [`@spinajs/di`](../di/README.md): the container that resolves the target by its `type` name; see [Lifetimes](../di/04-lifetimes.md) for `@PerInstanceCheck()`.
- [`@spinajs/util`](../util/README.md): the `ResiliencePipelineBuilder` the export retry is built on.
- [`@spinajs/http`](../http/19-request-storage-and-tracing.md): its request id middleware puts `traceId` and `spanId` into the log context, which this target exports as the record's trace context.

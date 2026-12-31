# Ship logs to an OpenTelemetry Collector with trace ids

Send your app's log entries to an OpenTelemetry Collector as OTLP log records. Each record carries the `traceId` and `spanId` of the span it was logged in, so a backend can jump from a trace to its log lines and back. Your logging code does not change: it is one target in the `logger` configuration.

## When to use

- You run an OpenTelemetry Collector (or a backend with an OTLP/HTTP receiver) and want logs next to traces.
- You need to find every log line of one request or job by its trace id, across services.
- You want structured fields and errors as queryable attributes, not as text to parse.

## What you need

- Packages: `@spinajs/log-otlp`, `@spinajs/log`, `@spinajs/di`, `@spinajs/configuration`, `@spinajs/tracing` (spans for your own code).
- A receiver for OTLP/HTTP with a JSON body, usually port `4318`. The target does **not** speak OTLP/gRPC (port `4317`).
- The bootstrap loop in your entry file: `LogBotstrapper.bootstrap()` installs the provider that copies the active span's ids into entries.

## Steps

1. Start a Collector with an OTLP/HTTP receiver. This minimal config prints every received record, which is enough to check the wiring:

```yaml
# otel-collector.yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
exporters:
  debug:
    verbosity: detailed
service:
  pipelines:
    logs:
      receivers: [otlp]
      exporters: [debug]
```

2. Add an `OtlpLogTarget` to the `logger` section. `endpoint` is the receiver's base URL: the target POSTs to `${endpoint}/v1/logs`. Set `resource['service.name']`, the field most backends group logs by.

```js title="config/logger.js"
export default {
  logger: {
    targets: [
      { name: 'Console', type: 'ConsoleTarget' },
      {
        name: 'Otlp',
        type: 'OtlpLogTarget',
        options: {
          endpoint: 'http://localhost:4318',
          resource: { 'service.name': 'billing-api', 'deployment.environment': 'development' },
        },
      },
    ],
    rules: [
      { name: 'LogOtlpTarget', level: 'warn', target: 'Console', final: true },
      { name: '*', level: 'info', target: ['Console', 'Otlp'] },
    ],
  },
};
```

The first rule sends the target's own diagnostics (logger `LogOtlpTarget`) to the console. The target never exports its own entries, so without that rule you would not see a failing export.

3. Import `@spinajs/log-otlp` once in your entry file, before the first logger resolves: the import registers the `OtlpLogTarget` type name. Run the bootstrap loop, then log as usual. Inside `withSpan`, every entry gets that span's ids.

```ts sample
import '@spinajs/log-otlp';
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { Log } from '@spinajs/log';
import { withSpan } from '@spinajs/tracing';

async function chargeCard(amount: number): Promise<void> {
  if (amount > 100) {
    throw new Error('card declined by issuer');
  }
}

async function payInvoice(invoiceId: number, amount: number): Promise<void> {
  const log = DI.resolve(Log, ['billing']);

  await withSpan('invoice.pay', { attributes: { 'invoice.id': invoiceId } }, async () => {
    log.info({ invoiceId, amount }, 'paying invoice ${invoiceId}');

    try {
      await chargeCard(amount);
      log.success({ invoiceId }, 'invoice ${invoiceId} paid');
    } catch (err) {
      log.error(err as Error, 'charge for invoice %d failed', invoiceId);
    }
  });
}

async function main() {
  await DI.resolve(Configuration);
  for (const bootstrapper of await DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }

  await payInvoice(1042, 129.9);

  await Log.flushAll();
}

void main();
```

4. Check the Collector output. The two entries arrive in one batch, under one resource with `service.name = billing-api`:

| `LogRecord` field | `info` entry | `error` entry |
| --- | --- | --- |
| `severityNumber` / `severityText` | `9` / `INFO` | `17` / `ERROR` |
| `body` | `paying invoice 1042` | `charge for invoice 1042 failed` |
| `attributes` | `logger = billing`, `invoiceId` (`intValue`), `amount` (`doubleValue`) | `logger = billing`, `exception.type`, `exception.message`, `exception.stacktrace` |
| `traceId`, `spanId` | the ids of the `invoice.pay` span | the same ids |

## How it works

1. `LogBotstrapper` sets a context provider that runs for every entry. It adds the scalar fields of `LogContext` and the `traceId` and `spanId` of the active OpenTelemetry span.
2. `OtlpLogTarget.write()` buffers the entry. The queue flushes every `interval` ms (default `3000`) or when `bufferSize` entries (default `10`) are waiting.
3. `toLogRecord()` maps each entry: `message` becomes `body`, `traceId` and `spanId` become top-level fields of the record, an `error` becomes the `exception.*` attributes, and every other field becomes an attribute.
4. The batch is POSTed as JSON to `/v1/logs`, with retries for network errors and `429`, `502`, `503`, `504`.

Inside an `@spinajs/http` action you do not need `withSpan`: the `RequestId` middleware puts `requestId`, `traceId` and `spanId` into the request's context, so every log line of the request carries them. See [Request storage and tracing](../../http/19-request-storage-and-tracing.md).

The full field mapping is on [OTLP log record mapping](../02-otlp-log-record-mapping.md); the target's options are on [OTLP log target](../01-otlp-log-target.md).

## Variations

- **Send the spans to the same Collector.** Import `@spinajs/telemetry-otel`, set `otel.enabled: true` and `otel.endpoint: 'http://localhost:4318/v1/traces'`; in an application that runs the bootstrappers, the export starts once the configuration is resolved. Note the difference: `otel.endpoint` is the full traces URL, the log target's `endpoint` is the base URL. See [`@spinajs/telemetry-otel`](../../telemetry-otel/README.md).
- **Continue a trace in a queue job.** Run the job under `extractTraceContext()` and `withSpan()` of `@spinajs/tracing`, and its log lines carry the caller's `traceId`. See [Add a request id and trace id to every log line](../../log/recipes/04-add-request-context.md).
- **A second collector for audit logs.** Declare two `OtlpLogTarget` definitions with unique names and route `audit*` loggers to one of them. See the example on [OTLP log target](../01-otlp-log-target.md#send-audit-logs-to-a-second-collector).
- **Check the payload without a Collector.** `toOtlp()` builds the exact JSON body from entries in a unit test. See [OTLP log record mapping](../02-otlp-log-record-mapping.md#check-what-a-log-entry-looks-like-on-the-wire).
- **Name the scope.** `options.scopeName` (default `@spinajs/log`) is sent as `scopeLogs[].scope.name`. The logger name is always the `logger` attribute.

## Pitfalls

- **`/v1/logs` in the endpoint.** The target appends it, so `http://localhost:4318/v1/logs` posts to `/v1/logs/v1/logs` and every export fails with `404`, which is not retried.
- **No bootstrap loop, no trace ids.** Without `LogBotstrapper.bootstrap()` entries get neither `LogContext` fields nor span ids.
- **Two service names.** The log target's `resource` is its own: it does not read `tracing.serviceName` of `@spinajs/tracing`. Set the same `service.name` in both, or the backend shows logs and traces under different services.
- **A trace id with no trace.** Entries carry the ids of every active span, also one the sampler did not record or no span exporter sent. The backend then has logs for a trace it never received.
- **`layout` has no effect.** The record body is the rendered `message`, not a formatted line. Put extra data into fields.
- **Fields named `traceId` or `spanId`.** They replace the span's ids on that record. `message` and `level` are reserved too and never become attributes.

## See also

- [OTLP log target](../01-otlp-log-target.md)
- [OTLP log record mapping](../02-otlp-log-record-mapping.md)
- [Send logs to a hosted OTLP backend with an API key, a spill file and a shutdown flush](02-ship-logs-to-a-hosted-backend.md)
- [Async context and tracing](../../log/12-async-context-and-tracing.md)
- [Trace a unit of work with `withSpan`](../../tracing/recipes/01-trace-your-own-code.md)

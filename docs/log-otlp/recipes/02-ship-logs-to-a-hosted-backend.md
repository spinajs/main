# Send logs to a hosted OTLP backend with an API key, a spill file and a shutdown flush

Ship production logs straight to a hosted observability backend that accepts OTLP/HTTP. The API key travels in a header from the environment, batches are sized for your traffic, entries the target gives up on land in a local file, and a shutdown signal flushes what is still buffered.

## When to use

- Your backend (or a gateway in front of it) accepts OTLP logs over HTTP with a JSON body and authenticates with a header.
- A backend outage or a wrong key must not silently lose the logs.
- The app runs in a container that gets `SIGTERM` on deploy and must not lose the last batch.

## What you need

- Packages: `@spinajs/log-otlp`, `@spinajs/log`, `@spinajs/di`, `@spinajs/configuration`.
- The backend's OTLP/HTTP base URL (without `/v1/logs`) and the name of its auth header, from the backend's documentation. Here they come from `OTLP_ENDPOINT` and `OTLP_API_KEY`.
- The setup from [Ship logs to an OpenTelemetry Collector with trace ids](01-ship-logs-to-an-otel-collector.md): the import of `@spinajs/log-otlp` and the bootstrap loop.

## Steps

1. Wrap the OTLP target in a `FallbackGroupTarget` whose last child is a `JsonFileTarget`. Read the endpoint and the key from the environment, so neither lands in the repository.

```js title="config/logger.prod.js"
export default {
  logger: {
    targets: [
      { name: 'Console', type: 'ConsoleTarget' },
      {
        name: 'Otlp',
        type: 'FallbackGroupTarget',
        options: {
          targets: [
            {
              name: 'OtlpBackend',
              type: 'OtlpLogTarget',
              options: {
                endpoint: process.env.OTLP_ENDPOINT,
                headers: { Authorization: `Bearer ${process.env.OTLP_API_KEY}` },
                resource: {
                  'service.name': 'billing-api',
                  'service.version': process.env.APP_VERSION ?? 'dev',
                  'deployment.environment': 'production',
                },
                bufferSize: 100,
                interval: 2000,
                maxBufferSize: 20000,
                timeout: 10000,
              },
            },
            { name: 'OtlpSpill', type: 'JsonFileTarget', options: { path: 'logs/otlp-undelivered.ndjson' } },
          ],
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

2. Size the batches for your traffic. All four keys sit in the OTLP child's `options`:

| Key | Default | Set it to |
| --- | --- | --- |
| `bufferSize` | `10` | Records per request. Raise it for busy services, so one request carries many records |
| `interval` | `3000` ms | The longest a quiet service waits before a partial batch is sent |
| `maxBufferSize` | `1000` | Records kept in memory while the backend is down: records per second × the outage you want to ride out. Beyond it the oldest go to the spill file |
| `timeout` | `5000` ms | One HTTP attempt. Every batch gets up to 6 attempts |

3. Flush on shutdown, with a time limit. `Log.flushAll()` exports what every target still buffers. While the backend is down, one flush can retry for about 45 s, longer than most orchestrators wait after `SIGTERM`, so race it against a limit.

```ts sample
import { Log } from '@spinajs/log';

const FLUSH_LIMIT_MS = 10_000;

async function flushLogs(): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, FLUSH_LIMIT_MS);
  });

  await Promise.race([Log.flushAll(), limit]);
  clearTimeout(timer);
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void flushLogs().then(() => process.exit(0));
  });
}
```

Crashes are covered already: the `uncaughtException` and `unhandledRejection` handlers of `@spinajs/log` log the error, flush every target for at most 5 s, then exit with `1` (unless `logger.exitOnUncaught` is `false`).

4. Report export health. `HasError` and `Error` stay set from a failed export until the next one succeeds. Resolve the target with the definition from the configuration: that returns the instance the logger uses.

```ts sample
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { ITargetsOption } from '@spinajs/log';
import { OtlpLogTarget } from '@spinajs/log-otlp';

export function otlpHealth(): { otlp: 'ok' | 'failing' | 'not configured'; reason?: string } {
  const targets = DI.get(Configuration)?.get<ITargetsOption[]>('logger.targets', []) ?? [];
  const group = targets.find((t) => t.name === 'Otlp');
  const children = (group?.options?.targets ?? []) as ITargetsOption[];
  const definition = children.find((t) => t.type === 'OtlpLogTarget');

  if (!definition) {
    return { otlp: 'not configured' };
  }

  const target = DI.resolve<OtlpLogTarget>('OtlpLogTarget', [definition]);
  if (!target.HasError) {
    return { otlp: 'ok' };
  }

  return { otlp: 'failing', reason: target.Error instanceof Error ? target.Error.message : String(target.Error) };
}
```

`Error` carries the failure's `name`, `message`, `code` and HTTP `status`, never the request, so the API key does not leak into the health response.

## How it works

```mermaid
sequenceDiagram
  participant T as OtlpLogTarget
  participant B as Hosted backend
  participant S as JsonFileTarget
  T->>B: POST /v1/logs (batch)
  alt 2xx
    B-->>T: ok, HasError cleared
  else network error, 429, 502, 503, 504
    B-->>T: error
    Note over T: up to 5 retries, 1 s to 5 s backoff, Retry-After capped at 5 s
    T->>T: batch back to the front of the buffer
  else 401, 403, 400, 404, 500
    B-->>T: error
    T->>S: OnDropped(entry) for each record
  end
  Note over T,S: buffer above maxBufferSize: the oldest records go to S
```

- `FallbackGroupTarget` sets the OTLP target's `OnDropped` hook to the spill target's `write()`. The target calls it only for entries it gives up on, so nothing is written twice.
- A transient failure keeps the batch in memory for the next flush. A permanent one (a wrong key answers `401`) drops it to the spill file at once: retrying would not help.
- Exports run one at a time. While a batch is retried, new records keep buffering up to `maxBufferSize`.

Details: [Delivery, retry and buffering](../03-delivery-retry-and-buffering.md) and [Drop hook and fallback targets](../04-drop-hook-and-fallback.md).

## Variations

- **Another header name.** Backends differ: put whatever the backend documents into `headers`, eg. `{ 'x-api-key': process.env.OTLP_API_KEY }`. Every entry of `headers` is sent with every export.
- **Your own hook instead of a file.** Count dropped entries or write them to `stderr` by assigning `OnDropped`, chaining any hook already set. See [`OnDropped`: custom handler](../04-drop-hook-and-fallback.md#ondropped-custom-handler).
- **A different retry policy.** The retry pipeline is fixed per instance; subclass the target to change it. See [Extending the OTLP target](../05-extending-the-otlp-target.md#change-the-retry-policy).
- **A Collector in between.** Send to a local Collector (recipe 01) and let it forward to the backend, when the backend accepts only OTLP/gRPC or protobuf, or you want the Collector's own retry and disk queue.

## Pitfalls

- **The key in the URL.** axios turns userinfo in `endpoint` into an `Authorization: Basic` header that replaces the one in `headers`. Keep secrets in `headers`.
- **A wrong key looks like a working setup.** `401` is not retried: every batch goes to the spill file, and only the `LogOtlpTarget` error line, `HasError` and the growing file show it. Route `LogOtlpTarget` to a target you watch.
- **An exit without `DI.dispose()` during an outage.** Records whose export fails with a transient error stay in memory and are lost when the process exits. `DI.dispose()` exports them once more and writes what fails again to the spill file.
- **`RetryingTarget` around the OTLP target.** `write()` never rejects, so the wrapper never retries. The target retries on its own.
- **A rule to a child's name.** Route rules to the group (`Otlp`), not to `OtlpBackend` or `OtlpSpill`: the group owns its children and their flush and dispose.
- **The spill file is not resent.** Ship it with your log agent, eg. the Collector's file log receiver, or replay it yourself.

## See also

- [Ship logs to an OpenTelemetry Collector with trace ids](01-ship-logs-to-an-otel-collector.md)
- [Delivery, retry and buffering](../03-delivery-retry-and-buffering.md)
- [Drop hook and fallback targets](../04-drop-hook-and-fallback.md)
- [Bootstrap, flushing and shutdown](../../log/14-bootstrap-flushing-and-shutdown.md)
- [Send error alerts to a webhook, with retries and a file fallback](../../log/recipes/06-ship-logs-to-a-service.md)

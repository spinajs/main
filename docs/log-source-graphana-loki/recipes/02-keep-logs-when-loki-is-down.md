# Keep logs when Loki is down

Loki restarts, rate-limits and rejects bad credentials. This recipe shows what the target does in each case, bounds the memory it uses meanwhile, and catches the entries it gives up on in a local NDJSON file. The code that logs never waits and never sees an error.

## When to use

- Losing log lines during a Loki outage or a deploy of Loki is not acceptable for some loggers (payments, audit).
- A burst of logs must not grow the process memory without bound while Loki is slow.
- You want to notice a wrong token or URL at once instead of finding an empty Grafana panel days later.

## What you need

- Packages: `@spinajs/log-source-graphana-loki`, `@spinajs/log`, `@spinajs/configuration`, `@spinajs/di`
- A writable fs provider for the spill file; the default `fs-log-default` writes under the working directory. See [File target](../../log/05-file-target.md).
- A Loki target set up as in [Ship logs to Grafana Loki with labels that stay cheap](01-ship-logs-to-loki.md).

## Steps

1. Wrap the Loki target in a `FallbackGroupTarget`: Loki first, a `JsonFileTarget` behind it. Rules route to the group's name, not to Loki.
2. Set `maxBufferSize` to the number of entries you accept to hold in memory during an outage (default `1000`).
3. Route `LogLokiTarget` (the target's own logger) and `FallbackGroupTarget` to the console with `final: true`. Push failures, drops and the overflow warning show up there.
4. In CLI commands and workers, `await Log.flushAll()` before the process exits.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Log } from '@spinajs/log';
import '@spinajs/log-source-graphana-loki';

class AppConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      logger: {
        targets: [
          { name: 'Console', type: 'ConsoleTarget' },
          {
            name: 'DurableLoki',
            type: 'FallbackGroupTarget',
            options: {
              targets: [
                {
                  name: 'Loki',
                  type: 'GraphanaLogTarget',
                  options: {
                    host: process.env.LOKI_HOST ?? 'http://loki:3100',
                    labels: { app: 'payments-worker', env: process.env.APP_ENV ?? 'development' },
                    bufferSize: 50,
                    maxBufferSize: 20000,
                  },
                },
                { name: 'LokiSpill', type: 'JsonFileTarget', options: { path: 'logs/loki-undelivered.ndjson' } },
              ],
            },
          },
        ],
        rules: [
          { name: 'LogLokiTarget', level: 'warn', target: 'Console', final: true },
          { name: 'FallbackGroupTarget', level: 'warn', target: 'Console', final: true },
          { name: '*', level: 'info', target: ['Console', 'DurableLoki'] },
        ],
      },
    };
  }
}

async function settlePayments(ids: string[]) {
  DI.register(AppConfiguration).as(Configuration);
  await DI.resolve(Configuration);

  const log = DI.resolve(Log, ['payments.settlement']);
  try {
    for (const paymentId of ids) {
      log.info({ paymentId }, 'Payment ${paymentId} settled');
    }
  } finally {
    await Log.flushAll();
  }
}

void settlePayments(['PAY-301', 'PAY-302']);
```

## How it works

Each flush posts the buffer to Loki through a retry pipeline. What happens next depends on the failure:

| Loki answers | Inside the flush | After the last retry | Reaches `LokiSpill` |
| --- | --- | --- | --- |
| `2xx` | done | | no |
| no response (refused, DNS, timeout), `429`, `502`, `503`, `504` | up to 5 retries, backoff 1 s to 5 s with jitter, `Retry-After` honoured up to 5 s | batch put back at the front of the buffer, sent again with the next flush | only when the buffer passes `maxBufferSize`, or when the container is disposed before Loki is back |
| `400`, `401`, `403`, `404`, `413`, `500`, any other status | no retry | batch dropped | yes, every entry of the batch |

```mermaid
flowchart LR
  W[log.info] --> B[Loki buffer]
  B -->|flush| P[POST /loki/api/v1/push]
  P -->|2xx| OK[delivered]
  P -->|transient, retries used up| B
  P -->|permanent error| S[LokiSpill file]
  B -->|more than maxBufferSize, oldest first| S
```

- `FallbackGroupTarget` sets the Loki target's `OnDropped` hook to the spill target's `write()`. The Loki target calls it for each entry it drops, so the file holds exactly what Loki never got.
- The buffer cap counts new and put-back entries together. During a long outage the oldest entries leave memory first and go to the file.
- The first overflow logs a warning on `LogLokiTarget`; it fires again only after a push has succeeded. Each failed flush logs an error there. The logged error carries the failure's message, code and HTTP status, not the axios request with its `Authorization` header.
- `send()` never rejects, so `log.flush()`, `Log.flushAll()` and container disposal finish even while Loki is down.

The full rules are in [Delivery, retry and buffering](../02-delivery-and-retry.md).

## Variations

- **Wait longer for Loki.** The retry schedule is fixed in `resolve()`. Subclass the target and assign a new `RetryPipeline`, eg. 8 retries and `Retry-After` up to 30 s, see [Retry policy: custom implementation](../03-extending-the-loki-target.md#retry-policy-custom-implementation).
- **Collect dropped entries in code.** For a target added at runtime with `log.addTarget()`, assign `OnDropped` yourself and read `HasError` and `Error` for a health check, see [Drop hook: custom implementation](../02-delivery-and-retry.md#drop-hook-custom-implementation).
- **Spill to another store.** The fallback is any target type: a `FileTarget` on an S3 or FTP fs provider, or an OTLP target from `@spinajs/log-otlp`.

## Pitfalls

- **A short outage leaves entries in memory, not in the file.** Transient failures are put back in the buffer; only overflow, permanent errors and a failed last push in `DI.dispose()` reach the spill. If the process ends without `DI.dispose()` while Loki is down, the entries still buffered are lost.
- **Slow shutdown during an outage.** A flush against an unreachable Loki retries for up to about 25 s with the default `timeout`, and `forceFlush()` waits for a running flush first. Give your shutdown that much time, or lower `timeout`.
- **`500` is not retried.** Loki answering `500` drops the batch to the spill at once.
- **`RetryingTarget` around Loki does nothing.** The Loki target never rejects a write, so a retrying wrapper never retries.
- **No rule for `LogLokiTarget`.** The Loki target ignores its own error lines, and the group counts them as accepted. When `*` routes only to the group, a failing push shows up nowhere.
- **Repeated entries.** A request that reached Loki but timed out is sent again, so a line can appear twice.

## See also

- [Delivery, retry and buffering](../02-delivery-and-retry.md)
- [Wrapper targets](../../log/07-wrapper-targets.md)
- [Bootstrap, flushing and shutdown](../../log/14-bootstrap-flushing-and-shutdown.md)
- [Send error alerts to a webhook, with retries and a file fallback](../../log/recipes/06-ship-logs-to-a-service.md)
- [Ship logs to Grafana Loki with labels that stay cheap](01-ship-logs-to-loki.md)

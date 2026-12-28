# Send error alerts to a webhook, with retries and a file fallback

Post every error to a chat or incident webhook. A failed post is retried with backoff, and when the webhook stays down the entry goes to a local file instead of being lost. You write one small target class; the retry and the fallback are configuration.

## When to use

- Errors should reach people at once: a Slack or Teams channel, an incident tool, your own intake API.
- The receiving service can be down, and you must not lose the entries or block the code that logs.
- You need a sink the package does not ship. For OTLP collectors use `@spinajs/log-otlp`; see [OTLP log target](../../log-otlp/01-otlp-log-target.md).

## What you need

- Packages: `@spinajs/log`, `@spinajs/di`, `@spinajs/configuration`
- A URL that accepts a JSON `POST`.
- The target module imported before the first logger resolves: the `type` name is looked up when a logger matches its rules.

## Steps

1. Write a target: extend `LogTarget`, register it with `@Injectable('<type name>')`, and implement `write(entry)`. Check `this.Options.enabled` first.
2. Throw (reject) from `write()` when the entry was not delivered. That is the signal the wrapper targets act on.
3. Render the text with `format(entry.Variables, this.Options.layout)`, so the definition's `layout` works as it does for the console.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { format } from '@spinajs/configuration';
import { ICommonTargetOptions, ILogEntry, LogTarget } from '@spinajs/log';

interface IWebhookTargetOptions extends ICommonTargetOptions {
  url: string;
}

@NewInstance()
@Injectable('WebhookAlertTarget')
export class WebhookAlertTarget extends LogTarget<IWebhookTargetOptions> {
  public async write(entry: ILogEntry): Promise<void> {
    if (!this.Options.enabled) {
      return;
    }

    const res = await fetch(this.Options.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: format(entry.Variables, this.Options.layout) }),
    });

    if (!res.ok) {
      throw new Error(`webhook answered ${res.status}`);
    }
  }
}
```

4. Compose it in config: `RetryingTarget` around the webhook, inside a `FallbackGroupTarget` whose last target is a `JsonFileTarget`. Route `error` and above to the group.

```js title="config/logger.prod.js"
export default {
  logger: {
    targets: [
      { name: 'Json', type: 'JsonTarget' },
      {
        name: 'Alerts',
        type: 'FallbackGroupTarget',
        options: {
          targets: [
            {
              name: 'AlertRetry',
              type: 'RetryingTarget',
              options: {
                maxAttempts: 4,
                delayMs: 250,
                target: {
                  name: 'Webhook',
                  type: 'WebhookAlertTarget',
                  url: 'https://hooks.example.com/services/ops',
                  layout: '${level} in ${logger}: ${message}${?error} (${error:message})${/error}',
                },
              },
            },
            { name: 'AlertSpill', type: 'JsonFileTarget', options: { path: 'logs/alerts-undelivered.ndjson' } },
          ],
        },
      },
    ],
    rules: [
      { name: '*', level: 'info', target: 'Json' },
      { name: '*', level: 'error', target: 'Alerts' },
    ],
  },
};
```

5. Log errors as usual. The call returns at once; delivery happens in the background.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Log } from '@spinajs/log';

async function main() {
  await DI.resolve(Configuration);
  const log = DI.resolve(Log, ['payments']);

  log.error(Object.assign(new Error('card declined by issuer'), { code: 'CARD_DECLINED' }), 'charge for order %d failed', 1042);
}

void main();
```

## How it works

```mermaid
sequenceDiagram
  participant Logger as FrameworkLogger
  participant Group as FallbackGroupTarget
  participant Retry as RetryingTarget
  participant Hook as WebhookAlertTarget
  participant Spill as JsonFileTarget
  Logger->>Group: write(entry)
  Group->>Retry: write(entry)
  Retry->>Hook: write(entry), up to 4 attempts
  Hook-->>Retry: rejects every time
  Retry-->>Group: rejects
  Group->>Spill: write(entry)
  Spill-->>Group: resolves (buffered to disk)
```

- Wrapper targets resolve their inner definitions through DI by `type`, exactly like top-level targets, so your class plugs in by name.
- `RetryingTarget` retries a rejected write with exponential backoff and jitter, starting at `delayMs`, for `maxAttempts` attempts in all, then rejects.
- `FallbackGroupTarget` tries its targets in order and stops at the first that does not reject. When all reject, it logs a warning on the `FallbackGroupTarget` logger; the caller never sees an error.
- Level methods do not wait for targets, so the backoff never slows the code that logs.

See [Wrapper targets](../07-wrapper-targets.md) for the rejection contract and [Custom targets](../08-custom-targets.md) for the full `LogTarget` contract.

## Variations

- **Batch instead of one request per entry.** For high volume, buffer entries in a `BatchQueue`, always resolve from `write()`, requeue a failed batch, and call `this.OnDropped?.(entry)` for entries you give up on. `FallbackGroupTarget` sets `OnDropped` to the next target's `write()`, so late failures still reach the file. See [Custom target: ship batches to an HTTP intake](../08-custom-targets.md#custom-target-ship-batches-to-an-http-intake).
- **Send to several sinks at once.** `SplitGroupTarget` writes every entry to all its `options.targets` in parallel and never rejects.
- **Cap the alerts.** Add `filters: [{ type: 'RateLimitFilter', limit: 20, intervalSeconds: 60, key: 'logger' }]` to the `Alerts` definition. See [Keep noisy and repeated log lines under control](05-control-noisy-logs.md).
- **Read secrets from the environment.** Pass the URL from `process.env` in the config file, so it never lands in the repository.
- **Ready-made network sinks.** `@spinajs/log-otlp` (`OtlpLogTarget`) and `@spinajs/log-source-graphana-loki` (`GraphanaLogTarget`) are self-healing targets that fit the same fallback chain. See [Drop hook and fallback](../../log-otlp/04-drop-hook-and-fallback.md).

## Pitfalls

- **Swallowing errors in `write()`.** A target that catches and resolves looks delivered: nothing is retried and the fallback never runs. Throw when the entry did not arrive.
- **Retrying a self-healing target.** `FileTarget`, `JsonFileTarget` and the OTLP and Loki targets never reject a write, so `RetryingTarget` around them does nothing.
- **Two definitions of one wrapper type.** The wrappers are singletons per type: a second `FallbackGroupTarget` definition reuses the first one's options and inner targets. Use one definition per wrapper type, or a subclass registered under another name.
- **Inner targets skip routing.** `filters` on an inner definition are not applied, and `enabled: false` does not take it out of the chain. Put filters on the wrapper's own definition.
- **Rejecting and calling `OnDropped` for the same entry** delivers it to the fallback twice. Do one or the other.

## See also

- [Wrapper targets](../07-wrapper-targets.md)
- [Custom targets](../08-custom-targets.md)
- [Send logs to different places per environment](02-route-logs-per-environment.md)
- [`@spinajs/log-otlp`](../../log-otlp/README.md)

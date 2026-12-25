# Ship logs to Grafana Loki with labels that stay cheap

Send every log line of a service to Loki, self-hosted or Grafana Cloud, and find it in Grafana by app, environment, logger and level. The target batches entries and pushes them over HTTP; you choose the labels, and the labels decide how many Loki streams you pay for.

## When to use

- Your team already reads logs in Grafana, or runs Loki next to the app.
- Several services or environments log into one Loki, and you filter by `app` and `env`.
- You want request ids and order ids searchable in Grafana without turning each one into a Loki stream.

## What you need

- Packages: `@spinajs/log-source-graphana-loki`, `@spinajs/log`, `@spinajs/configuration`, `@spinajs/di`
- A Loki base URL (the target appends `/loki/api/v1/push`).
- For Grafana Cloud: the Loki URL and the numeric user shown on the stack's Loki details page, and a Cloud access policy token with the `logs:write` scope as the password.
- Credentials kept out of committed files: read them from the environment, or use a config var protocol, see [Keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md).

## Steps

1. Import `@spinajs/log-source-graphana-loki` once in your entry file. The import registers the target type `GraphanaLogTarget` (spelled `Graphana`).
2. Add a target with `type: 'GraphanaLogTarget'`. Put `host`, `auth` and `labels` under `options`.
3. Keep `labels` static and few: the app name, the environment, at most a region. Every other value goes into the line through `layout`.
4. Route the target's own logger, `LogLokiTarget`, to the console with `final: true`, before the `*` rule. The target never pushes its own entries, so without that rule its "cannot write to Loki" errors reach only the other targets of the `*` rules.
5. Log with structured fields as usual, and flush before a short-lived process ends.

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
            name: 'Loki',
            type: 'GraphanaLogTarget',
            layout: '${message}${?requestId} requestId=${requestId}${/requestId}${?error} error=${error:message}${/error} host=${hostname}',
            options: {
              host: process.env.LOKI_HOST ?? 'http://loki:3100',
              auth: process.env.LOKI_USER ? { username: process.env.LOKI_USER, password: process.env.LOKI_TOKEN ?? '' } : undefined,
              labels: { app: 'billing-api', env: process.env.APP_ENV ?? 'development' },
            },
          },
        ],
        rules: [
          { name: 'LogLokiTarget', level: 'warn', target: 'Console', final: true },
          { name: '*', level: 'debug', target: 'Console' },
          { name: '*', level: 'info', target: 'Loki' },
        ],
      },
    };
  }
}

async function main() {
  DI.register(AppConfiguration).as(Configuration);
  await DI.resolve(Configuration);

  const log = DI.resolve(Log, ['billing.invoices']);
  log.info({ requestId: 'req-8f3a', invoiceId: 'INV-1042' }, 'Invoice ${invoiceId} paid');
  log.error(new Error('card declined by issuer'), 'Charge for INV-1043 failed');

  await Log.flushAll();
}

void main();
```

6. Query the lines in Grafana Explore. Select streams with labels, then filter the text:

```
{app="billing-api", env="production", level="ERROR"}
{app="billing-api", logger="billing.invoices"} |= "req-8f3a"
```

## How it works

- `write()` copies the entry, stamps it with the current time in nanoseconds and puts it in a buffer. The code that logs never waits for Loki.
- The buffer is pushed every `interval` ms (default `3000`) or as soon as `bufferSize` entries (default `10`) wait. One push is one `POST /loki/api/v1/push`.
- Each pushed stream carries your `labels` plus two labels the target adds: `logger` (the logger name) and `level` (`INFO`, `WARN`, `ERROR`, ...). Entries with the same label set share one stream.
- Each line is `layout` rendered against the entry's fields, so `${requestId}` comes from the call or from the ambient `LogContext`, and `${hostname}` from the built-in layout variables.
- With `auth.username` set, every request carries `Authorization: Basic base64(username:password)`. Without it, no `Authorization` header is sent.

The number of streams is the product of the distinct values of every label: here `app` x `env` x logger names x levels. Loki indexes labels, not line text, so a small label set keeps Loki fast and cheap, and `|=` filters find ids in the text.

See [Loki target](../01-loki-target.md) for every option and the exact request body.

## Variations

- **Tune batching.** For a busy service raise `bufferSize` (fewer, larger requests) and `interval`; `timeout` (default `1000` ms) bounds each HTTP attempt:

```ts
options: { host: 'http://loki:3100', labels: { app: 'orders-api', env: 'production' }, bufferSize: 100, interval: 5000, timeout: 3000 }
```

- **Only warnings and errors in Loki.** Set the Loki rule to `level: 'warn'` and keep `debug` on the console. See [Send logs to different places per environment](../../log/recipes/02-route-logs-per-environment.md).
- **Request ids without passing them around.** Inside HTTP actions the `RequestId` middleware puts `requestId` into the log context; for jobs use `LogContext.with()`. See [Add a request id and trace id to every log line](../../log/recipes/04-add-request-context.md).
- **Multi-tenant Loki (`X-Scope-OrgID`).** The target sends no tenant header. Subclass it and set the header on its HTTP client, see [Loki target: custom implementation](../03-extending-the-loki-target.md#loki-target-custom-implementation).
- **Mask card numbers or tokens before they leave the process.** Override `send()`, see [Payload: custom implementation](../03-extending-the-loki-target.md#payload-custom-implementation).

## Pitfalls

- **Ids as labels.** `labels: { requestId: ... }` or a user id creates one stream per value. Put such values in the line with `layout`.
- **Ids in logger names.** `logger` is a label too: `DI.resolve(Log, ['import-' + jobId])` makes a stream per job. Use a fixed logger name and log the id as a field.
- **Credentials in `host`.** axios turns `https://user:token@...` into its own Basic header, which replaces the one built from `auth`. Use `auth`.
- **A missing `labels.app`.** `labels` has no default; without it the streams have no `app` label at all.
- **Extra labels in typed code.** `IGraphanaOptions` types `labels` as `{ app: string }`. Extra keys such as `env` work at runtime, but a value typed as `IGraphanaOptions` rejects them. Declare extra labels in config files or in `onLoad()` as above, where the target options are not typed.
- **`process.exit()` right after logging.** The buffer is in memory; call `await Log.flushAll()` first.

## See also

- [Loki target](../01-loki-target.md)
- [Keep logs when Loki is down](02-keep-logs-when-loki-is-down.md)
- [Layouts](../../log/03-layouts.md)
- [Send error alerts to a webhook, with retries and a file fallback](../../log/recipes/06-ship-logs-to-a-service.md)

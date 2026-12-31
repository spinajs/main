# Log and measure from a library without depending on `@spinajs/log`

Write a reusable package that logs and records timings, but leaves the choice of targets, rules and metric sinks to the app that installs it. The package depends on `@spinajs/log-common` only; the app brings `@spinajs/log`, and the library's lines and measurements flow through the app's own configuration.

## When to use

- You publish a package (internal or on npm) that other SpinaJS apps install, and it should log what it does.
- The package must not pull in the file targets, rotation and configuration that come with `@spinajs/log`, or must also run in a browser.
- You want the app, not the library, to decide where the lines go and which timings become warnings or Prometheus metrics.

## What you need

- Packages: `@spinajs/log-common` and `@spinajs/di` as dependencies of the library; `@spinajs/log` and `@spinajs/testing` as dev dependencies for its tests.
- `experimentalDecorators` in the library's `tsconfig.json` for `@Logger`, and no `useDefineForClassFields: true`.
- An app that imports `@spinajs/log` (or registers its own `Log`): see [Add logging to a service](../../log/recipes/01-add-logging-to-a-service.md).

## Steps

1. Declare the dependencies. This is how the SpinaJS packages themselves do it (`@spinajs/orm-history`, `@spinajs/workflow`, `@spinajs/cache-orm` and others): `log-common` at run time, `log` only for tests. Use the same version as the app's other `@spinajs/*` packages.

```json
{
  "name": "@acme/webhooks",
  "type": "module",
  "dependencies": {
    "@spinajs/di": "3.0.23",
    "@spinajs/log-common": "3.0.23"
  },
  "devDependencies": {
    "@spinajs/log": "3.0.23",
    "@spinajs/testing": "3.0.23"
  }
}
```

2. Give the library's classes a `@Logger('<name>')` property typed as `Log`. Pick one dotted prefix for the whole package (`webhooks`, `webhooks.retry`), so an app routes or silences it with one rule.
3. Log with fields, not printf arguments, for anything that comes from outside (URLs, ids, payloads): `${field}` templates escape their values. Put an `Error` under the `error` field; the `error` serializer keeps its stack, `cause` chain and `code`.
4. Use `warnOnce(key, ...)` for configuration warnings that every container or every call would otherwise repeat.
5. Time the operations an app may want to watch with `Perf.start()` / `span.end()` or `Perf.measure()`, and count events with `Perf.count()`. Name metrics `<area>.<operation>`; keep `labels` low-cardinality and put URLs and ids in `fields`.

```ts sample
import { Injectable, Singleton } from '@spinajs/di';
import { Log, Logger, Perf } from '@spinajs/log-common';

export interface IWebhook {
  url: string;
  event: string;
  payload: unknown;
}

@Singleton()
@Injectable()
export class WebhookSender {
  @Logger('webhooks')
  protected Log!: Log;

  public SigningSecret?: string;

  public async send(hook: IWebhook): Promise<boolean> {
    if (!this.SigningSecret) {
      this.Log.warnOnce('unsigned', 'webhooks: no signing secret is set, receivers cannot verify deliveries');
    }

    const span = Perf.start('webhooks.send', { labels: { event: hook.event } });
    try {
      const response = await fetch(hook.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(hook.payload),
      });
      span.end({ url: hook.url, status: response.status });

      if (!response.ok) {
        Perf.count('webhooks.failed', 1, { event: hook.event });
        this.Log.warn({ event: hook.event, url: hook.url, status: response.status }, 'webhook ${event} to ${url} answered ${status}');
        return false;
      }

      this.Log.debug({ event: hook.event, url: hook.url }, 'webhook ${event} delivered to ${url}');
      return true;
    } catch (err) {
      span.end({ url: hook.url });
      Perf.count('webhooks.failed', 1, { event: hook.event });
      this.Log.error({ event: hook.event, url: hook.url, error: err }, 'webhook ${event} to ${url} failed');
      return false;
    }
  }
}
```

6. In the app, route the library's loggers and set a threshold for its metric. `@spinajs/log`'s `LogMetricSink` writes a `warn` line on the `perf` logger for each `webhooks.send` span at or over 2 s.

```js title="config/logger.js"
export default {
  logger: {
    targets: [{ name: 'Console', type: 'ConsoleTarget' }],
    rules: [
      { name: 'webhooks', level: 'info', target: 'Console', final: true },
      { name: '*', level: 'debug', target: 'Console' },
    ],
    perf: {
      thresholds: { 'webhooks.send': 2000, 'orm.query': 200, 'http.request': 1000, default: 0 },
    },
  },
};
```

```ts
// app entry: the app, not the library, imports @spinajs/log
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import '@spinajs/log';
import { WebhookSender } from '@acme/webhooks';

await DI.resolve(Configuration);
await DI.resolve(WebhookSender).send({ url: 'https://hooks.example.com/orders', event: 'order.paid', payload: { id: 1042 } });
```

7. In the library's tests, import `@spinajs/log` so the lines go through a real logger, boot a test app whose logger writes to a `BlackHoleTarget`, and register a recording `PerfSink` to assert on measurements. Call `Perf.refreshSinks()` after the registration: `Perf` caches the sink list on first use. The empty-logger setup is the one the SpinaJS packages use in their own tests.

```ts title="test/webhooks.test.ts"
import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { IPerfMetric, Perf, PerfSink } from '@spinajs/log-common';
import { useTestApp } from '@spinajs/testing';
import { WebhookSender } from '../src/index.js';

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };
const seen: IPerfMetric[] = [];

class RecordingPerfSink extends PerfSink {
  public collect(metric: IPerfMetric): void {
    seen.push(metric);
  }
}

describe('WebhookSender', () => {
  const app = useTestApp({
    config: { logger: SILENT },
    register: (container) => container.register(RecordingPerfSink).as(PerfSink),
  });

  beforeEach(() => {
    seen.length = 0;
    Perf.refreshSinks();
  });

  it('times the call and counts a failed delivery', async () => {
    const sender = await app().resolve(WebhookSender);
    // nothing listens on port 9, so the request fails at once
    const delivered = await sender.send({ url: 'http://127.0.0.1:9/hook', event: 'order.paid', payload: {} });

    expect(delivered).to.equal(false);
    expect(seen.some((m) => m.kind === 'span' && m.name === 'webhooks.send')).to.equal(true);
    expect(seen.some((m) => m.kind === 'counter' && m.name === 'webhooks.failed')).to.equal(true);
  });
});
```

## How it works

```mermaid
sequenceDiagram
  participant Lib as WebhookSender (library)
  participant DI as DI container
  participant FL as FrameworkLogger (app)
  participant P as Perf
  participant S as PerfSinks (app)
  Lib->>DI: first read of @Logger('webhooks')
  DI-->>Lib: logger built by the factory the app registered under Log
  Lib->>FL: warn(fields, template)
  FL->>FL: rules, filters, targets of the app
  Lib->>P: start('webhooks.send') then end(fields)
  P->>DI: resolve every PerfSink, once
  P->>S: collect(metric)
```

- `Log` is an abstract class token. `@Logger()` defines a getter that resolves `DI.resolve(Log, [name])` on first read, so the library never names an implementation. Importing `@spinajs/log` registers the factory that returns a cached `FrameworkLogger` per name, which reads the app's `logger.targets` and `logger.rules`.
- `Perf` is a process-wide facade in `log-common`. It sends each metric to every class registered under `PerfSink`: `LogMetricSink` from `@spinajs/log`, `PromMetricSink` and `InMemoryPerfSink` from `@spinajs/telemetry`, or the app's own. With no sink registered, measurements cost a timer read and go nowhere.
- `warnOnce()` keys are scoped by logger name and shared by every instance of that name, so the warning appears once per process even when each child container builds its own `WebhookSender`.

See [Logger contract](../01-logger-contract.md) and [Perf instrumentation](../09-perf-instrumentation.md) for the full API.

## Variations

- **A logger per part of the library.** `this.Log.child('retry')` returns the logger `webhooks.retry`; an app rule for `webhooks.*` matches it, a rule for `webhooks` alone does not.
- **Time a whole call.** `await Perf.measure('webhooks.sign', () => sign(payload))` returns the function's result and records a failed call with its error. The `@Measure()` decorator does the same for a method, but it comes from `@spinajs/log`: in a library that depends on `log-common` only, call `Perf.measure()`.
- **Shrink your own objects in every log line.** Register a serializer for a field name your library owns, eg. `registerSerializer('webhook', (v) => ({ event: (v as IWebhook).event }))`. Serializers are process-wide, so use a name no app would choose for something else. See [Serializers](../05-serializers.md#custom-serializer).
- **Request ids without code.** When the app runs `@spinajs/log` in Node, its request context reaches the library's lines through the [ambient log context](../04-ambient-log-context.md); see [Add a request id and trace id to every log line](../../log/recipes/04-add-request-context.md).
- **Tests without `@spinajs/log`.** Register a small recording `Log` factory instead of importing `@spinajs/log`; the [custom `Log` implementation](../01-logger-contract.md#log-custom-implementation) shows one. To assert on log lines through the real pipeline, use a recording target, as in [Check log output in tests](../../log/recipes/07-capture-logs-in-tests.md).

## Pitfalls

- **No `Log` registered.** `log-common` has no console fallback. If nothing registers `Log`, the library works and its log lines are lost. An app that wants them imports `@spinajs/log` (or registers its own `Log`); say so in the library's README. Only `@Logger` is silent: a call on `DI.resolve(Log, [name])` throws a `TypeError` then.
- **Importing `@spinajs/log` from library source.** It registers the `Log` factory and every shipped target as a side effect, and forces the dependency on every consumer. Keep it in `devDependencies` and import it only in tests.
- **Two copies of `@spinajs/log-common` or `@spinajs/di`.** DI matches classes by identity. If the library resolves its own nested copy, its `Log` and `PerfSink` are different classes from the ones the app registered, so its log lines are lost and no sink receives metrics. Keep the versions in step with the app; `npm ls @spinajs/log-common` must show one version.
- **Assigning the `@Logger` property.** `protected Log: Log = ...` throws at construction, and a class field from `useDefineForClassFields` hides the getter. Declare it `protected Log!: Log;`.
- **High-cardinality labels.** URLs, ids or SQL in `labels` become one Prometheus series each in `PromMetricSink`. Put them in `fields` (the `span.end()` argument), as above.

## See also

- [Logger contract](../01-logger-contract.md)
- [Perf instrumentation](../09-perf-instrumentation.md)
- [Add logging to a service](../../log/recipes/01-add-logging-to-a-service.md)
- [Find slow code and log it](../../log/recipes/08-find-slow-code.md)
- [Package a log target that apps enable by name](02-package-a-log-target.md)

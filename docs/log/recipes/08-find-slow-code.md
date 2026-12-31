# Find slow code and log it

Time the operations you care about, get a `warn` line only when one is slower than its threshold, and see one summary line per request with the time each operation took. `Perf` does the timing; the default sink writes the results through your normal log rules.

## When to use

- Some requests are slow, and you need to know which step: queries, a report build, a remote call.
- You want an alert line for a slow operation, not a line for every call.
- You plan to export the same measurements as metrics later (Prometheus) without changing the code.

## What you need

- Packages: `@spinajs/log`, `@spinajs/di`, `@spinajs/configuration`
- `experimentalDecorators` in `tsconfig.json` for `@Measure`.
- The bootstrap loop in your entry file, for per-request rollups. `@spinajs/http` writes the rollup at the end of each request; `@spinajs/orm-sql` already measures `orm.query`.

## Steps

1. Put `@Measure('<area>.<operation>')` on a method. It times the method, sync or async, and records a failed call with its error.
2. Time a block inside a method with `Perf.start(name)` and `span.end(fields?)`, and count things with `Perf.count(name, delta)`.
3. Set a threshold per metric name under `logger.perf.thresholds`, in milliseconds. A span at or over it is logged at `warn` on the `perf` logger. `0` means never slow.
4. Route the `perf` logger like any other, or leave it to your catch-all rule.

```js title="config/logger.js"
export default {
  logger: {
    perf: {
      thresholds: { 'orm.query': 200, 'http.request': 1000, 'reports.build': 3000, 'reports.aggregate': 500, default: 0 },
    },
  },
};
```

```ts sample
import { DI, Injectable, Singleton } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Measure, Perf } from '@spinajs/log';

interface ISaleRow {
  region: string;
  revenueCents: number;
}

@Singleton()
@Injectable()
class SalesReport {
  @Measure('reports.build', { labels: { report: 'sales' } })
  public async build(year: number, load: (year: number) => Promise<ISaleRow[]>): Promise<Map<string, number>> {
    const rows = await load(year);
    Perf.count('reports.rows', rows.length, { report: 'sales' });

    const span = Perf.start('reports.aggregate');
    const totals = new Map<string, number>();
    for (const row of rows) {
      totals.set(row.region, (totals.get(row.region) ?? 0) + row.revenueCents);
    }
    span.end({ regions: totals.size, year });

    return totals;
  }
}

async function main() {
  await DI.resolve(Configuration);

  const report = DI.resolve(SalesReport);
  const totals = await report.build(2026, async () => {
    await new Promise((resolve) => setTimeout(resolve, 3200));
    return [
      { region: 'eu', revenueCents: 120_000 },
      { region: 'us', revenueCents: 98_000 },
    ];
  });

  console.log(totals);
}

void main();
```

The build takes over 3000 ms, so the `perf` logger writes `Slow reports.build: <ms>ms` at `warn`. The fast aggregate step writes nothing. Inside an HTTP request, one more `info` line sums the request up: `perf rollup [<requestId>]: reports.build x1 3204ms, ...`.

## How it works

- `Perf` sends every span, counter and value to all registered `PerfSink`s. The default sink, `LogMetricSink`, turns them into log entries on the `perf` logger:
  - a failed span: `error`, `<name> failed after <ms>ms`;
  - a span at or over its threshold: `logger.perf.overThresholdLevel` (default `warn`), `Slow <name>: <ms>ms`;
  - other spans: nothing, unless `logUnderThreshold` selects them;
  - counters and values: `trace`, only with `logCounters: true`.
- Spans and counts inside a request add up in a per-request scope that lives in the [log context](04-add-request-context.md). `@spinajs/http` hands it to the sinks at the end of the request, and `LogMetricSink` writes the rollup line.
- `labels` are low-cardinality dimensions for metric backends; `fields` are extra data for the log entry only.

See [Performance measurement](../15-performance-measurement.md) for every option.

## Variations

- **Trace every query for a while.** `logUnderThreshold: ['orm.query']` with `underThresholdLevel: 'debug'` logs every query span, not only slow ones. Route `perf` to its own target with a `final` rule so the console stays readable:

  ```js
  rules: [
    { name: 'perf', level: 'debug', target: 'PerfFile', final: true },
    { name: '*', level: 'info', target: 'Console' },
  ]
  ```

- **Time a function without a class.** `await Perf.measure('pdf.render', () => renderPdf(invoice), { fields: { invoiceId } })` returns the function's result.
- **Prometheus or your own sink.** `@spinajs/telemetry` adds `PromMetricSink`. Any class registered with `@Injectable(PerfSink)` receives every metric and every rollup. See [Custom perf sinks](../16-custom-perf-sinks.md).
- **A rollup per queue job.** Give each job its own scope with `setPerfScopeBackend()` and send it with `Perf.flushScope()`. See [Perf scope backend](../15-performance-measurement.md#perf-scope-backend).
- **Turn it off.** `logger.perf.enabled: false` silences `LogMetricSink` only; `Perf.Enabled = false` makes every `Perf` call a pass-through.

## Pitfalls

- **High-cardinality labels.** `labels: { userId }` makes one metric series per user in `PromMetricSink`. Put ids in `fields`.
- **Reserved field names.** A field named `message`, `level` or `logger` is left out of the log entry. Use other names.
- **No threshold, no line.** `default: 0` means a metric without its own threshold is never slow. Add a threshold for every name you want alerts on.
- **A sink imported after the first measurement** is ignored: the sink list is resolved once. Call `Perf.refreshSinks()` after importing it late.
- **No bootstrap loop, no rollup.** Spans are still measured and logged, but there is no per-request scope.

## See also

- [Performance measurement](../15-performance-measurement.md)
- [Custom perf sinks](../16-custom-perf-sinks.md)
- [Add a request id and trace id to every log line](04-add-request-context.md)
- [Send logs to different places per environment](02-route-logs-per-environment.md)

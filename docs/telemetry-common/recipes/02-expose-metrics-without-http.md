# Expose metrics from a worker or a batch job

Get the metrics of a process that has no `@spinajs/http` into Prometheus. A long-running worker serves `render()` on a small Node server for Prometheus to scrape; a job that exits after a few seconds pushes its registry to a Pushgateway before it ends.

## When to use

- A queue consumer, a scheduler process or a socket worker runs without the HTTP stack, so `GET /metrics` of `@spinajs/telemetry` is not there.
- A cron job (nightly export, data import) ends before Prometheus could scrape it, but its row count and last success time must reach a dashboard.
- The process already publishes metrics through `@spinajs/telemetry-common` (its own set, or `orm_*` from `@spinajs/orm`).

## What you need

- Packages: `@spinajs/telemetry-common`, `@spinajs/di`. For the Pushgateway also `prom-client` at the same major version (`^14.2.0`): `Pushgateway` is a runtime class, which `@spinajs/telemetry-common` does not re-export.
- A Prometheus server, and for jobs a [Pushgateway](https://github.com/prometheus/pushgateway).

## Steps

1. In a long-running worker, serve the registry on its own port. `render()` is async; send its result with `contentType()` as the `Content-Type`. `collectDefault()` adds the `process_*` and `nodejs_*` series (heap, event loop lag, CPU) that `@spinajs/telemetry` would otherwise add at boot.

```ts sample
import { createServer } from 'node:http';
import { DI } from '@spinajs/di';
import { Metrics } from '@spinajs/telemetry-common';
import type { Gauge } from '@spinajs/telemetry-common';

const metrics = DI.resolve(Metrics);
metrics.collectDefault();

const worker = metrics.defineMetrics('mailworker', [
  { name: 'jobs_in_progress', help: 'Emails the worker is sending now', type: 'gauge', labelNames: ['queue'] },
]);
const inProgress = worker['jobs_in_progress'] as Gauge<string>;

export async function sendNext(queue: string, send: () => Promise<void>): Promise<void> {
  inProgress.inc({ queue });
  try {
    await send();
  } finally {
    inProgress.dec({ queue });
  }
}

const server = createServer((req, res) => {
  if (req.method !== 'GET' || req.url !== '/metrics') {
    res.statusCode = 404;
    res.end();
    return;
  }

  metrics
    .render()
    .then((body) => {
      res.setHeader('Content-Type', metrics.contentType());
      res.end(body);
    })
    .catch(() => {
      res.statusCode = 500;
      res.end();
    });
});

server.listen(Number(process.env.METRICS_PORT ?? 9464));

process.once('SIGTERM', () => server.close());
```

2. Point Prometheus at the worker's port.

```yaml
scrape_configs:
  - job_name: mail-worker
    static_configs:
      - targets: ['mail-worker:9464']
```

3. In a short job, record into `Metrics` as usual, then push the private registry once the work is done. Pass `metrics.getRegistry()` as the third argument: without it prom-client pushes its global registry, which holds none of these metrics.

```ts sample
import type { IncomingMessage } from 'node:http';
import { DI } from '@spinajs/di';
import { Metrics } from '@spinajs/telemetry-common';
import type { Counter, Gauge } from '@spinajs/telemetry-common';
import { Pushgateway } from 'prom-client';

declare function exportOrdersToWarehouse(): Promise<number>;

async function nightlyExport(): Promise<void> {
  const metrics = DI.resolve(Metrics);
  const job = metrics.defineMetrics('order_export', [
    { name: 'rows_total', help: 'Rows written by the last nightly export', type: 'counter' },
    { name: 'duration_seconds', help: 'Seconds the last nightly export took', type: 'gauge' },
    { name: 'last_success_timestamp_seconds', help: 'Unix time of the last successful export', type: 'gauge' },
  ]);

  const stopTimer = (job['duration_seconds'] as Gauge<string>).startTimer();
  const rows = await exportOrdersToWarehouse();
  stopTimer();

  (job['rows_total'] as Counter<string>).inc(rows);
  (job['last_success_timestamp_seconds'] as Gauge<string>).setToCurrentTime();

  const gateway = new Pushgateway(process.env.PUSHGATEWAY_URL ?? 'http://pushgateway:9091', {}, metrics.getRegistry());
  const { resp } = await gateway.push({ jobName: 'order-export' });

  const status = (resp as IncomingMessage | undefined)?.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    throw new Error(`Pushgateway answered ${status}`);
  }
}

nightlyExport().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
```

4. Alert on the age of the last success, not on the job's own error. A failed run pushes nothing, so the Pushgateway keeps showing the previous run.

```promql
time() - order_export_last_success_timestamp_seconds > 26 * 3600
```

## How it works

- `Metrics` keeps every metric in one private prom-client `Registry`. `render()` awaits `registry.metrics()`; `contentType()` returns the registry's `text/plain; version=0.0.4; charset=utf-8`.
- `collectDefault()` calls prom-client's `collectDefaultMetrics({ register })` on that private registry; a second call on the same instance does nothing.
- prom-client's `Pushgateway` renders the registry it was given and sends it to `<url>/metrics/job/<jobName>`. `push()` uses `PUT` and replaces every metric of that job group; `pushAdd()` uses `POST` and replaces only metrics with the same name.
- Both methods resolve on any HTTP answer, a `400` included; they reject only when the connection fails. Check `resp.statusCode` yourself, as in step 3.

See [Metrics service](../01-metrics-service.md#serve-metrics-from-a-worker-with-no-http-framework) and [Registry access](../04-registry-access.md).

## Variations

- **Several replicas of one job.** Add a grouping key, so each replica keeps its own group on the Pushgateway: `gateway.push({ jobName: 'order-export', groupings: { instance: os.hostname() } })`.
- **Delete a job's group** when the job is retired: `gateway.delete({ jobName: 'order-export' })`.
- **A label on every series of the worker.** `metrics.getRegistry().setDefaultLabels({ worker: 'mail' })` before the first scrape; see [Registry access](../04-registry-access.md#label-every-metric-with-the-region).
- **Metrics of a library that uses prom-client's global registry.** Merge it into the output with `Registry.merge()`; see [Registry access](../04-registry-access.md#merge-prom-clients-global-registry).
- **The process also serves HTTP through SpinaJS.** Then install `@spinajs/telemetry` instead and use its endpoint, scrape token and request metrics: [Scrape your app with Prometheus](../../telemetry/recipes/01-scrape-metrics-with-prometheus.md).

## Pitfalls

- **prom-client's own `register.metrics()` and `contentType` export read the global registry.** They render none of the `Metrics` series. Call `render()` and `contentType()` on the service.
- **`collectDefault()` in a pushing job** sends the `process_*` series of a process that has already exited, and they stay on the Pushgateway. Leave it out of jobs.
- **A Pushgateway is not for long-running processes.** It never forgets a value, so a crashed worker looks alive. Scrape workers; push only from jobs that end.
- **Each worker on one host needs its own port.** Read it from configuration or the environment, as `METRICS_PORT` above.
- **The scrape server has no access control.** Bind it to an internal interface or network; it exposes heap sizes and every label value.

## See also

- [Metrics service](../01-metrics-service.md)
- [Publish metrics from a library without the HTTP stack](01-instrument-a-library.md)
- [Scrape your app with Prometheus](../../telemetry/recipes/01-scrape-metrics-with-prometheus.md)
- [prom-client](https://github.com/siimon/prom-client): `Pushgateway` and the registry API

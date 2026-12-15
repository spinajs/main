# Tag every span with its tenant

A trace backend full of requests from every tenant is hard to use when one customer reports a slow page. Import `@spinajs/tenancy-tracing` and every span started in a tenant scope carries `spina.tenant.id`, child spans and the HTTP server span included, so one attribute filter shows that tenant's traces.

## When to use

- One tenant reports errors or slow responses, and you need its traces, not everyone's.
- You want to tell cross-tenant work (a nightly purge, a report over all tenants) apart from tenant work in the backend.
- Jobs and scheduled runs execute inside a tenant, and their spans should show which one.

## What you need

- Packages: `@spinajs/tenancy-tracing`, `@spinajs/tenancy`, `@spinajs/tracing`, and an exporter on the tracing hub, here `@spinajs/telemetry-otel`.
- Tracing started by SpinaJS (the default), not by an OpenTelemetry SDK of your own; for that case see [Variations](#variations).
- Code that runs in a tenant scope: a route behind `TenantMiddleware` of [`@spinajs/tenancy-http`](../../tenancy-http/02-tenant-middleware.md), or `runInTenant` / `runAcrossTenants`, see [Run work inside a tenant](../../tenancy/recipes/01-run-work-in-a-tenant.md).

## Steps

1. Turn the OTLP export on. Without an exporter on the hub, nothing is recorded and the attribute goes nowhere.

```ts
// src/config/otel.ts of your app
export default {
  tracing: {
    serviceName: 'billing-api',
  },
  otel: {
    enabled: true,
  },
};
```

2. Import `@spinajs/tenancy-tracing` once in the app entry, before the entry resolves the bootstrappers. Its `TenantTracingBootstrapper` attaches the processor to the hub when `Configuration` resolves.
3. Run your work in a tenant scope. Every span started inside it gets the tenant id; inside `runAcrossTenants` it gets `*`.

```ts sample
import '@spinajs/tenancy-tracing';
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { OtelTracing } from '@spinajs/telemetry-otel';
import { withSpan } from '@spinajs/tracing';

async function rebuildSearchIndex(tenantId: string): Promise<number> {
  return runInTenant(tenantId, () =>
    withSpan('search.rebuild', {}, async () => {
      // this span and every span under it, ORM queries included, carry spina.tenant.id = tenantId
      return withSpan('search.rebuild.documents', {}, async () => 120);
    }),
  );
}

async function purgeExpiredSessions(): Promise<void> {
  // spina.tenant.id = '*'; the reason string is not exported
  await runAcrossTenants('nightly session purge', () => withSpan('sessions.purge', {}, async () => undefined));
}

export async function main(): Promise<void> {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);
  (await DI.resolve(OtelTracing)).start();

  await rebuildSearchIndex('t7f3k9q2');
  await purgeExpiredSessions();

  // Detaches the OTLP processor, which exports the spans still buffered.
  await DI.dispose();
}
```

4. In the tracing backend, filter on the span attribute `spina.tenant.id`. The filter syntax depends on the backend; the values are fixed:

| Filter | Finds |
| --- | --- |
| `spina.tenant.id = "t7f3k9q2"` | spans of that tenant: its requests, jobs, scheduled runs and the queries under them |
| `spina.tenant.id = "*"` | cross-tenant work only (`runAcrossTenants`, `@AllTenants` routes). No tenant id contains `*` |
| `spina.tenant.id` does not exist | spans started with no scope: `@NoTenant` routes, routes without `TenantMiddleware`, boot work |

## How it works

1. `TenantTracingBootstrapper` waits for `Configuration`, then adds one `TenantSpanProcessor` to the `@spinajs/tracing` hub with `{ enricher: true }`. It attaches once per hub, however often the bootstrapper runs.
2. An enricher does not make the hub record. The OTLP processor that `OtelTracing.start()` adds is a sink and turns recording on; see [Send spans to a backend or the console](../../tracing/recipes/03-export-spans.md#how-it-works).
3. In `onStart` of each span, the processor reads `tenantScope()` and sets `spina.tenant.id` to the tenant id, to `*` across all tenants, or leaves it unset without a scope.
4. The HTTP server span starts before `TenantMiddleware` applies the scope. The processor remembers such a SERVER span and tags it when the scope changes under it, so the root of a request trace carries the tenant too.

The full rules are on the [package page](../README.md#how-it-works).

## Variations

- **Requests.** With `@spinajs/tenancy-http`, a route behind `TenantMiddleware` needs no code: the server span, the route span and the spans of the action carry the tenant. On a request without an applied scope, the first `runInTenant` or `runAcrossTenants` directly under the server span tags it.
- **Queue jobs and scheduled runs.** A job that [`@spinajs/tenancy/queue` runs inside its tenant](../../tenancy/recipes/05-carry-the-tenant-into-jobs.md) is tagged like any other work in the scope. `@spinajs/scheduler` sets `spina.tenant.id` itself on the `run <schedule>` span of a run that has a tenant, because that span starts before the run enters the scope.
- **An app that owns its OpenTelemetry SDK.** With `tracingState().owner === 'external'` there is no hub and the bootstrapper attaches nothing. Add the processor to your SDK, before the exporter:

```ts sample
import { BasicTracerProvider, ConsoleSpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { TenantSpanProcessor } from '@spinajs/tenancy-tracing';

export const provider = new BasicTracerProvider({
  spanProcessors: [new TenantSpanProcessor(), new SimpleSpanProcessor(new ConsoleSpanExporter())],
});
```

- **From a log line to the trace.** `@spinajs/log` writes the same tenant as the `Tenant` field, next to `traceId`; see [Async context and tracing](../../log/12-async-context-and-tracing.md). Filter the logs by tenant, then open the trace by its id.

## Pitfalls

- **Readable tenant ids in a third-party backend.** The id leaves the process with every exported span and stays there for the retention period. When traces leave your infrastructure, use opaque ids (`t7f3k9q2`) and keep the customer name in the tenant record.
- **Expecting the tenant on policy spans.** Policy spans start outside the action's scope and carry no tenant. Read the tenant from the route span or the server span of the same trace.
- **An exporter that reads attributes only in its own `onStart`.** It misses the tenant of the HTTP server span, which is set after the span starts. Exporters that read the span when it ends, such as the OTLP `BatchSpanProcessor`, see it.
- **Grouping metrics by the tenant.** The package sets a span attribute only; it adds no metric label or log field. If your backend derives metrics from spans, keep `spina.tenant.id` out of their dimensions: every tenant becomes its own time series.
- **Importing the package too late.** A bootstrapper whose module is imported after the entry resolved the bootstrapper list never runs, and no span gets the attribute. Import it in the app entry.

## See also

- [`@spinajs/tenancy-tracing`](../README.md)
- [Check that spans carry the tenant in a test](02-test-the-tenant-on-spans.md)
- [Span attribute names](../../tracing/01-span-attributes.md)
- [Send spans to a backend or the console](../../tracing/recipes/03-export-spans.md)
- [Tracing service of `@spinajs/telemetry-otel`](../../telemetry-otel/01-tracing-service.md)
- [Run work inside a tenant](../../tenancy/recipes/01-run-work-in-a-tenant.md)

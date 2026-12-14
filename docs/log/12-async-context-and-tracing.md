# Async context and tracing

`LogContext` holds ambient fields for the current async operation (a request, a job). Every entry logged inside it, by any logger, at any depth, gets those fields without passing them around. The trace ids in that context come from `@spinajs/tracing`; the `traceparent` helpers of this package are deprecated.

## How it works

1. `LogContext` resolves the DI singleton `AsyncLocalStorage` from `node:async_hooks` on every call. `@spinajs/http` runs each action inside the same instance with `req.storage` as the store.
2. `LogBotstrapper.bootstrap()` calls `setLogContextProvider(() => scalarContext(LogContext.active()))`.
3. `createLogMessageObject()` calls the provider for every entry and merges the result at the **lowest** precedence: core fields, logger variables and call fields override it. A provider that throws is ignored.
4. `scalarContext()` keeps only `string`, `number`, `boolean` and `bigint` values, plus `Principal` rendered as `type:id` and `Tenant` rendered as the tenant id. Objects, arrays, dates, `null` and functions are dropped.
5. In `@spinajs/http`, the `RequestId` middleware sets `requestId`, takes the ids of the active server span (`activeTraceIds()` of `@spinajs/tracing`) or, without one, continues an inbound `traceparent` with `extractTraceContext()` and `childTraceIds()`, stores `traceId` and `spanId` in `req.storage`, and sends the `traceparent` (`traceparentOf()`) and `x-request-id` response headers.

```mermaid
sequenceDiagram
  participant Http as @spinajs/http
  participant Store as AsyncLocalStorage
  participant Code as your service
  participant Log as FrameworkLogger
  Http->>Store: run(req.storage, action)
  Http->>Store: requestId, traceId, spanId
  Code->>Log: info('order placed')
  Log->>Store: provider(): scalarContext(active())
  Log->>Log: entry has requestId, traceId, spanId
```

## API

| Member | Effect |
| --- | --- |
| `LogContext.active()` | Current store, or `{}` outside any context. |
| `LogContext.with(vars, fn)` | Runs `fn` with `{ ...active(), ...vars }` as the store and returns its result. Nested calls accumulate; the outer store is not changed. |
| `LogContext.set(key, value)` | Writes into the current store in place. No-op outside a context. |
| `LogContext.bind(fn)` | Returns `fn` bound to the current store, for callbacks run later (timers, emitters). Returns `fn` itself outside a context. |
| `scalarContext(ctx)` | The scalar projection used for log entries. |
| `setLogContextProvider(fn)` | Replaces the provider `createLogMessageObject()` calls. From `@spinajs/log-common`, re-exported. |
| `parseTraceparent(value)` | Status: Deprecated. Use `extractTraceContext` of `@spinajs/tracing`. `{ version, traceId, parentId, flags, sampled }`, or `null` for missing, malformed, version `ff` or all-zero ids. Case-insensitive. |
| `newTraceContext(inbound?)` | Status: Deprecated. Use `activeTraceIds` / `childTraceIds` of `@spinajs/tracing`. Continues a valid inbound header (same `traceId` and `sampled`, new `spanId`) or starts a sampled trace. |
| `formatTraceparent(ctx)` | Status: Deprecated. Use `traceparentOf` or `injectTraceContext` of `@spinajs/tracing`. `00-<traceId>-<spanId>-<01 \| 00>`. |
| `randomTraceId()`, `randomSpanId()` | Status: Deprecated. Use `childTraceIds` of `@spinajs/tracing`. 32 and 16 lowercase hex chars from `crypto.getRandomValues`. |
| `ITraceContext` | Status: Deprecated. Use `TraceIds` of `@spinajs/tracing`. `{ traceId, spanId, sampled }`. |

The deprecated helpers are removed in 5.0. They mint ids of their own, outside any span, so a trace they continue never reaches the tracing backend. Run the work inside a span instead (`withSpan` of `@spinajs/tracing`, under the context `extractTraceContext()` read from the inbound header): log lines then take `traceId` and `spanId` from that span, and `injectTraceContext()` sends it on. `childTraceIds()` mints ids for code that runs outside any span; they are unsampled, so the trace continues in logs and headers but nothing is recorded.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Ambient store | `AsyncLocalStorage`, DI singleton (resolved by class) | the instance `@spinajs/http` runs actions in | | Shared on purpose; register another instance only if you also want to detach from http's request store. |
| Context provider | `setLogContextProvider(fn)`, one module-level function | `() => scalarContext(LogContext.active())`, set by `LogBotstrapper` | browser entry: same, set at import | Call `setLogContextProvider()` **after** `LogBotstrapper.bootstrap()`, which overwrites it. |

### Replacing the context provider

Replace it to add process-wide fields or to read another store. Keep it cheap and non-throwing: it runs for every entry.

```ts sample
import { Bootstrapper, DI } from '@spinajs/di';
import { LogContext, scalarContext, setLogContextProvider } from '@spinajs/log';
import { hostname } from 'os';

const node = { host: hostname(), region: process.env.AWS_REGION ?? 'local', pid: process.pid };

export async function bootApp(): Promise<void> {
  for (const b of await DI.resolve(Array.ofType(Bootstrapper))) {
    await b.bootstrap();
  }

  // After LogBotstrapper: it installs the default provider during bootstrap().
  setLogContextProvider(() => ({ ...node, ...scalarContext(LogContext.active()) }));
}
```

## Important behaviour

- On Node, without `LogBotstrapper.bootstrap()`, the provider stays the default `() => ({})`: `LogContext` still works for your own reads, but entries get no ambient fields.
- Only scalars reach entries. Pass objects as call fields.
- `Principal` (set by authentication) is rendered as `type:id`; `%` and `:` in `type` are percent-encoded and control characters escaped, so an id cannot forge a log line.
- `Tenant` (the scope `@spinajs/tenancy` sets) is rendered as the tenant id, with control characters escaped, or `*` while code runs across all tenants; without that package the field never appears. A malformed value (no `kind`, an empty id, a cross-tenant scope without a reason) is dropped.
- `set()` mutates the store object, which inside a request is `req.storage`; other code reading `req.storage` sees the key.
- `with()` copies the store: keys set inside it are lost when it returns. `set()` inside `with()` changes only the copy.
- Callbacks registered outside a context (eg. an `EventEmitter` listener added at boot) run without it; wrap them with `LogContext.bind()` when they are registered inside one.
- The browser `LogContext` has no async isolation: `with()` holds the context only for the synchronous part of `fn`. See [Browser build](18-browser-build.md).

## Best practices

- Wrap each unit of background work (queue job, cron tick, socket message) in `LogContext.with({ jobId, ... }, ...)`.
- Propagate traces on outgoing calls: `injectTraceContext(headers)` of `@spinajs/tracing` writes the current `traceparent` into the headers.
- Keep ambient keys short and stable (`requestId`, `tenant`, `jobId`); they appear on every line and every JSON record.

## Patterns and antipatterns

```ts
// Don't: thread the job id through every call by hand
await processInvoice(jobId, invoice, log);

// Do: set it once; every logger inside sees it
await LogContext.with({ jobId }, () => processInvoice(invoice));
```

## Examples

### Correlate a queue job with the request that queued it

```ts sample
import { context, ROOT_CONTEXT } from '@opentelemetry/api';
import { DI } from '@spinajs/di';
import { Log, LogContext } from '@spinajs/log';
import { activeTraceIds, extractTraceContext, injectTraceContext, traceparentOf, withSpan } from '@spinajs/tracing';

interface IJob {
  id: string;
  tenant: string;
  traceparent?: string;
  payload: { invoiceId: number };
}

export async function runJob(job: IJob, handler: (payload: IJob['payload']) => Promise<void>): Promise<void> {
  const log = DI.resolve(Log, ['jobs.invoices']);
  const parent = extractTraceContext(job.traceparent ? { traceparent: job.traceparent } : {}, ROOT_CONTEXT);

  // traceId and spanId of log lines come from the active span
  await context.with(parent, () =>
    withSpan(`job ${job.id}`, {}, () =>
      LogContext.with({ jobId: job.id, tenant: job.tenant }, async () => {
        log.info({ invoiceId: job.payload.invoiceId }, 'processing invoice ${invoiceId}');

        const headers: Record<string, string> = { 'content-type': 'application/json' };
        injectTraceContext(headers);
        await fetch('http://billing.internal/render', { method: 'POST', headers, body: JSON.stringify(job.payload) });

        await handler(job.payload);
        log.success('invoice job done');
      }),
    ),
  );
}

export function enqueueFromRequest(payload: IJob['payload']): IJob {
  const ctx = LogContext.active();
  const ids = activeTraceIds();
  return { id: crypto.randomUUID(), tenant: String(ctx.tenant ?? 'default'), traceparent: ids ? traceparentOf(ids) : undefined, payload };
}
```

## Related

- [Layouts](03-layouts.md): print `${requestId}` or `${traceId}` on text lines.
- [Performance measurement](15-performance-measurement.md): the per-request `perf` accumulator lives in the same store.
- `@spinajs/http`: the `RequestId` middleware and the per-action store.
- [`@spinajs/tracing`](../tracing/README.md): the trace ids, `traceparent` propagation and spans.

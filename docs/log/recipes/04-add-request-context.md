# Add a request id and trace id to every log line

Find every line one request or one background job wrote, across all services and loggers, without passing an id through every call. `LogContext` holds ambient fields for the current async operation, and every entry logged inside it gets them.

## When to use

- A user reports an error, and you need every line of that request, not only the error.
- A queue job, cron tick or socket message should carry its `jobId` on every line.
- Several services log one operation, and a shared `traceId` should tie their lines together.

## What you need

- Packages: `@spinajs/log`, `@spinajs/di`, `@spinajs/configuration`, `@spinajs/tracing`, `@opentelemetry/api`
- The bootstrap loop in your entry file. `LogBotstrapper.bootstrap()` installs the provider that copies the context into entries; without it, entries get no ambient fields.
- Inside HTTP actions: `@spinajs/http`. Its `RequestId` middleware already puts `requestId`, `traceId` and `spanId` into the context. See [Request storage and tracing](../../http/19-request-storage-and-tracing.md).

## Steps

1. Run the bootstrap loop once at startup.
2. For work outside an HTTP action, wrap each unit in `LogContext.with({ ...fields }, fn)`. Every log call inside `fn`, at any depth and after any `await`, gets those fields.
3. Continue the caller's trace: run the job under `extractTraceContext({ traceparent }, ROOT_CONTEXT)` (`context.with()` of `@opentelemetry/api`) inside a span of its own (`withSpan` of `@spinajs/tracing`). The span keeps the caller's `traceId` and has a new `spanId`, or starts a new trace when the job has no `traceparent`. Log lines take both ids from the active span.
4. Send the trace on with outgoing calls: `injectTraceContext(headers)` of `@spinajs/tracing` writes the active span's `traceparent`.
5. Add values found later with `LogContext.set(key, value)`.

```ts sample
import { context, ROOT_CONTEXT } from '@opentelemetry/api';
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Log, LogContext } from '@spinajs/log';
import { extractTraceContext, injectTraceContext, withSpan } from '@spinajs/tracing';

interface IInvoiceJob {
  id: string;
  tenant: string;
  traceparent?: string;
  invoiceId: number;
}

async function renderInvoice(invoiceId: number): Promise<number> {
  const log = DI.resolve(Log, ['invoices.render']);
  log.debug({ invoiceId }, 'rendering invoice ${invoiceId}');
  return 3;
}

async function runInvoiceJob(job: IInvoiceJob): Promise<void> {
  const log = DI.resolve(Log, ['jobs.invoices']);
  const parent = extractTraceContext(job.traceparent ? { traceparent: job.traceparent } : {}, ROOT_CONTEXT);

  await context.with(parent, () =>
    withSpan(`job ${job.id}`, {}, () =>
      LogContext.with({ jobId: job.id, tenant: job.tenant }, async () => {
        log.info({ invoiceId: job.invoiceId }, 'job started for invoice ${invoiceId}');

        const pages = await renderInvoice(job.invoiceId);
        LogContext.set('pages', pages);

        const headers: Record<string, string> = {};
        injectTraceContext(headers);
        log.info({ target: 'mailer.internal', traceparent: headers.traceparent }, 'calling ${target}');

        log.success('job done');
      }),
    ),
  );
}

async function main() {
  await DI.resolve(Configuration);
  for (const bootstrapper of await DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }

  await runInvoiceJob({ id: 'job-81', tenant: 'acme', invoiceId: 1042, traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' });
}

void main();
```

All four entries carry `jobId`, `tenant`, and the `traceId` and `spanId` of the job's span (tracing is on by default), including the one from `invoices.render`, which knows nothing about the job. The `success` entry also carries `pages`.

6. Show the fields on text lines. JSON targets write every field anyway; a text layout prints only what it names:

```js
// config/logger.js
export default {
  logger: {
    targets: [{ name: 'Console', type: 'ConsoleTarget', layout: '${time} ${level} [${requestId}${jobId}] ${message} (${logger})' }],
    rules: [{ name: '*', level: 'info', target: 'Console' }],
  },
};
```

A placeholder with no value renders empty, so one layout serves requests and jobs.

## How it works

- `LogContext` reads and writes the DI singleton `AsyncLocalStorage`. `@spinajs/http` runs each action inside the same instance, with the request's storage as the store.
- `LogBotstrapper` installs a context provider that runs for every entry: the scalar fields of the current store, then the `traceId` and `spanId` of an active OpenTelemetry span when there is one.
- Ambient fields have the lowest precedence. Fields of the call and logger variables override them.
- Only scalars (`string`, `number`, `boolean`, `bigint`) reach entries. Objects are dropped, except a `Principal` (rendered as `type:id`) and a tenancy `Tenant` (rendered as the tenant id).

See [Async context and tracing](../12-async-context-and-tracing.md) for the full API. The `traceparent` helpers of `@spinajs/log` (`newTraceContext`, `formatTraceparent`, `parseTraceparent`) are deprecated; use the `@spinajs/tracing` functions above.

## Variations

- **Read the context.** `LogContext.active()` returns the current store, or `{}` outside one, eg. to copy `traceId` into a queued message so the job that runs it later can continue the trace.
- **Callbacks registered later.** An `EventEmitter` listener or a timer callback added inside a context runs outside it. Wrap it: `emitter.on('done', LogContext.bind(() => log.info('upload finished')))`.
- **Process-wide fields.** Add `host`, `region` or a release tag to every line with your own provider, set after the bootstrap loop: `setLogContextProvider(() => ({ region: 'eu-west-1', ...scalarContext(LogContext.active()) }))`. See [Replacing the context provider](../12-async-context-and-tracing.md#replacing-the-context-provider).
- **Parse a header yourself.** `extractTraceContext({ traceparent: value }, ROOT_CONTEXT)` of `@spinajs/tracing` returns an OpenTelemetry context (without `ROOT_CONTEXT` it starts from the active context, so a malformed header inside a span gives that span); `trace.getSpanContext(ctx)` of `@opentelemetry/api` gives its `traceId`, `spanId` and `traceFlags`, or `undefined` for a malformed header.

## Pitfalls

- **No bootstrap loop, no ambient fields.** `LogContext` still stores values, but entries do not get them. Run the loop before the first request or job.
- **`with()` copies the store.** Keys set with `set()` inside `with()` are gone when it returns. Inside an HTTP action, `set()` writes into the request storage, which other code reads too.
- **Objects in the context never reach entries.** Pass objects as call fields: `log.info({ cart }, 'checkout')`.
- **An active OpenTelemetry span wins.** Its `traceId` and `spanId` override the ones you put into the context.
- **Per-request values in the message.** `log.info('job ' + jobId + ' started')` makes every message unique; filters that collapse repeats and searches by message stop working. Keep ids in fields.

## See also

- [Async context and tracing](../12-async-context-and-tracing.md)
- [Layouts](../03-layouts.md)
- [`@spinajs/http` request storage and tracing](../../http/19-request-storage-and-tracing.md)
- [Find slow code and log it](08-find-slow-code.md)

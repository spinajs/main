# `@spinajs/tracing`

OpenTelemetry bootstrap for SpinaJS: context manager, W3C propagation and one tracer provider with pluggable span processors.

This page shows what the framework traces by default, where each span comes from and how spans relate. The feature pages are the API reference, the recipes cover configuration, export and tests.

## Install

```sh
npm install @spinajs/tracing
```

## Features

| Feature | What it does |
| --- | --- |
| [Span attribute names](01-span-attributes.md) | `SpinaAttr`: the `spina.*` attribute keys, with the packages that set each; `spina.tenant.id` is set by `@spinajs/tenancy-tracing` |
| [Provider, sampling and processors](02-provider-sampling-and-processors.md) | Who owns the tracer provider, `TracingOptions`, the samplers, the `SpanProcessorHub`, what runs with tracing off |
| [Spans and trace context](03-spans-and-trace-context.md) | `withSpan`, the trace id helpers, inject and extract, where the active span follows your code, what must not go into an attribute |
| [Where each span comes from](#where-each-span-comes-from) | Every span the framework starts: name, kind, package |

## Recipes

Step-by-step guides for common tasks, from spans around your own code to sampling, exporters, trace propagation and span assertions in tests: [tracing recipes](recipes/README.md).

## Quick start

```ts sample
import { withSpan } from '@spinajs/tracing';

// spina.tenant.id comes from the tenant scope when @spinajs/tenancy-tracing is imported
export async function renderInvoice(invoiceId: number): Promise<void> {
  await withSpan('invoice.render', { attributes: { 'invoice.id': invoiceId } }, async () => {
    // render and store the invoice
  });
}
```

## What is on by default

Started without a span processor, tracing runs in **id-only mode**. Every span gets a trace id and a span id, an inbound `traceparent` is continued, outbound calls and messages carry one, every HTTP response has a `traceparent` header, and log lines carry `traceId` and `spanId`. Nothing is recorded or exported: attributes and events set on a span are dropped. The first processor you attach turns recording on; see [Configure tracing](recipes/02-configure-tracing.md#how-it-works) and [Send spans to a backend or the console](recipes/03-export-spans.md).

## One request as a trace

`@spinajs/tracing-e2e` asserts this trace for `POST /e2e/invoices`: a policy allows the request, the action inserts an invoice and emits `InvoiceCreated`, and the message handler counts the invoices.

```text
POST /e2e/invoices                       SERVER
├── policy AccessPolicy                  INTERNAL
│   └── authz.check                      INTERNAL
└── route InvoicesController.create      INTERNAL
    ├── db.query (INSERT)                CLIENT
    └── publish InvoiceCreated           PRODUCER
        └── process InvoiceCreated       CONSUMER
            └── db.query (SELECT COUNT)  CLIENT
```

- `policy AccessPolicy` is a child of the server span: the route's policies run before its action.
- `authz.check` is a child of the policy span, which asked for the decision.
- `route InvoicesController.create` is a child of the server span. It covers argument extraction and the action.
- The `INSERT` is a child of the route span, because the action ran it.
- `publish InvoiceCreated` is a child of the route span, because the action emitted the message.
- `process InvoiceCreated` is a child of `publish`: the message headers carry the publish span's `traceparent`, and the consumer continues it.
- The `SELECT COUNT` is a child of `process`, because the handler ran it.

The whole tree shares one trace id. A request the policy refuses has no route, insert or publish span.

## Where each span comes from

| Span name | Kind | Package | Started in |
| --- | --- | --- | --- |
| `<METHOD> <route path>` | SERVER | `@spinajs/http` | `src/middlewares/Tracing.ts`. Named by the method alone when no route matched, `HTTP` for a method outside the standard ones. |
| `policy <Policy>` | INTERNAL | `@spinajs/http` | `src/route-builder.ts` |
| `route <Controller>.<action>` | INTERNAL | `@spinajs/http` | `src/route-builder.ts` |
| `authn.authenticate` | INTERNAL | `@spinajs/authn` | `src/service/default-authn-service.ts` |
| `authz.check`, `authz.explain` | INTERNAL | `@spinajs/authz` | `src/engine/authorizer.ts` |
| `db.query` | CLIENT | `@spinajs/orm-sql` | `src/tracing.ts`, one per statement |
| `publish <Name>` | PRODUCER | `@spinajs/queue` | `src/tracing.ts`: an emit, or the outbox relay sending a stored message |
| `create <Name>` | PRODUCER | `@spinajs/queue` | `src/tracing.ts`: an emit that wrote an outbox row (the `publish` span renamed) |
| `process <Name>` | CONSUMER | `@spinajs/queue` | `src/tracing.ts` |
| `run <schedule>` | INTERNAL | `@spinajs/scheduler` | `src/run/tracing.ts`, one per attempt |
| `step <name>` | INTERNAL | `@spinajs/scheduler` | `src/run/RunContext.ts` |
| `workflow <name>` | INTERNAL | `@spinajs/workflow` | `src/tracing.ts`, one per activation |
| `step <name>`, `emit <name>` | INTERNAL | `@spinajs/workflow` | `src/context.ts`, one per attempt of a step or `ctx.emit` whose body runs; one answered from the journal gets none |
| `socket <command>` | SERVER | `@spinajs/http-socket` | `src/dispatcher.ts`. `socket _OTHER` for a command the registry does not know. |

The attributes each span carries are listed in [Span attribute names](01-span-attributes.md).

## Child or link

A span is a child when the work it measures is part of the work that started it. Work that runs later, on its own schedule, starts a new trace with a link back:

- **Queue consumer.** The `process` span of an ordinary message is a child of `publish`. The `process` span of a delayed, repeating or cron message is a root span linked to `publish`: the delivery outlives the trace that scheduled it, and a repeating message would make that trace endless.
- **Outbox relay.** The relay's `publish` is a root span linked to the emit's `create`: the relay sends long after the request, and belongs to no caller. The message keeps the headers of `create`, so the consumer stays a child of `create`.
- **Scheduler.** An attempt the scheduler loop claims gets a root `run` span, because the loop claims it long after whatever queued it. An inline run executes inside the call that started it, so its `run` span is that caller's child. Either way, a retry links to the attempt before it, and a resumed run links to the last attempt of the run it resumes.
- **Workflow.** Each activation's `workflow` span is a root span linked to the trace that started the instance: activations run on the engine loop, after the start call returned.

## The trace id outside HTTP

In a queue handler, a scheduler step, a workflow step and a socket command, `activeTraceIds()` returns the current `{ traceId, spanId, sampled }`, and `undefined` outside any span. Code that stamps a row with a trace id reads it there, not from the HTTP request store, which those handlers do not have.

```ts sample
import { activeTraceIds } from '@spinajs/tracing';

export function auditFields(): { TraceId: string | null } {
  return { TraceId: activeTraceIds()?.traceId ?? null };
}
```

## Errors

Every framework span records a failure by its class only: `error.type` is the error's class name, the status is ERROR with the class name as its message, and there is no `exception` event. Three spans follow the OpenTelemetry HTTP conventions instead: the HTTP SERVER span sets `error.type` to the status code on a 5xx (ERROR, no message) and to `aborted` when the client left before the reply; a `route` span whose error was answered with a 4xx gets `error.type` only, without ERROR status; a `socket` span uses the reply's wire error code (`internal`, `not_found`, ...). None of them carries the error's message. A driver error embeds the statement's parameters in its message, and a validation error the payload. The message is in the log line, which has the same `traceId`. A span of your own keeps the message when you pass `markSpanError` to `withSpan`; see [Trace a unit of work](recipes/01-trace-your-own-code.md#variations).

A `process` span whose delivery ended in `RedeliverLater` has no ERROR status: it carries `spina.queue.redelivery: true`, because the handler asked for the message again and did not fail.

## Spans that never end

A span that never ends is never exported. Two framework spans can stay open:

- A streamed select read with `next()` by hand and dropped without `return()`. `for await` always calls `return()`. See [Query spans](../orm/13-observability-and-resilience.md#query-spans).
- A scheduler or workflow step whose body never settles after the run was aborted.

The span above them still ends, so the trace shows the parent without that child.

## An OpenTelemetry SDK of your own

When another OpenTelemetry SDK registered a tracer provider before SpinaJS starts tracing, `tracingState().owner` is `'external'`. SpinaJS starts nothing of its own, and every SpinaJS span goes to that SDK through the OpenTelemetry API. There is no hub then:

- Add exporters, and `TenantSpanProcessor` of `@spinajs/tenancy-tracing`, to your SDK.
- `useInMemorySpans()` refuses with `useInMemorySpans: tracing is owned by 'external'; add a processor to that SDK instead`.
- `OtelTracing` of `@spinajs/telemetry-otel` warns and stays inactive.

See also [Who owns tracing](02-provider-sampling-and-processors.md#who-owns-tracing).

## What tracing costs

The budget is one id-only span (`startSpan` and `end`) under 1 µs. `packages/tracing/test/id-only-cost.test.ts` checks it when `SPINAJS_BENCH=1` is set. It times 100 000 spans per sample, takes the median of seven samples after three warm-up runs, and reports three numbers with the CPU, the Node version and the load average:

| Measure | Budget |
| --- | --- |
| The OpenTelemetry API's no-op tracer (reference) | none |
| Id-only mode | under 1 000 ns per span |
| Recording, with one processor that drops every span | none, reported |

Figures follow from a calibration run on an idle machine. Transaction control statements (`BEGIN`, `COMMIT`, `ROLLBACK`, savepoints) get no span.

## Query plans of slow queries

`db.Explain` of `@spinajs/orm` captures the statements of slow builders and their plans, keyed by the same fingerprint a `db.query` span carries as `spina.db.fingerprint`. The keys, the cost when it is off and the per-database caveats are in [Slow queries](../orm/13-observability-and-resilience.md#slow-queries).

## Bundled applications

In a bundle (esbuild and similar) the tracer's version is `'unknown'`: the bundle ships no `package.json` of `@spinajs/tracing`. Every span then carries `'unknown'` as its instrumentation scope version; the tracer name stays `@spinajs`.

## Related packages

- [`@spinajs/tenancy`](../tenancy/README.md): the tenant scope whose id `SpinaAttr.Tenant` names.
- [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md): sets `SpinaAttr.Tenant` on every span from that scope.
- [`@spinajs/log`](../log/12-async-context-and-tracing.md): the same tenant as the `Tenant` field of log lines.
- [`@spinajs/telemetry-otel`](../telemetry-otel/README.md): tracing service and span processors.

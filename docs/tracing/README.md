# `@spinajs/tracing`

OpenTelemetry tracing for SpinaJS apps. The framework starts spans for requests, queries, messages and jobs and continues the trace of an incoming request; you add spans around your own code. Trace ids work at once, but spans are recorded only when you attach a span processor.

## Install

```sh
npm install @spinajs/tracing
```

## Features

| Feature | What it does |
| --- | --- |
| [Framework spans](04-framework-spans.md) | Look up the spans SpinaJS starts by itself, how they nest and how they record errors |
| [Spans and trace context](03-spans-and-trace-context.md) | Add your own spans, read the current trace id, pass a trace to another process |
| [Provider, sampling and processors](02-provider-sampling-and-processors.md) | Choose which traces are recorded, attach span processors, or use your own SDK |
| [Span attribute names](01-span-attributes.md) | Reuse the `spina.*` attribute keys of the framework on your own spans |
| [Recipes](recipes/README.md) | Step-by-step guides, from your first span to sampling, exporters and span tests |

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

## Not in this package

It does not send spans to a backend: [`@spinajs/telemetry-otel`](../telemetry-otel/README.md) exports them over OTLP/HTTP, or you [attach a processor of your own](recipes/03-export-spans.md). It does not put the tenant on spans: [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md) does.

## What is on by default

Started without a span processor, tracing runs in **id-only mode**. Every span gets a trace id and a span id, an inbound `traceparent` is continued, queue messages, and commands (not durable ones) and streams of `@spinajs/http-socket-client`, carry one, every HTTP response has a `traceparent` header, and log lines carry `traceId` and `spanId`. Nothing is recorded or exported: attributes and events set on a span are dropped. The first processor you attach that is not an enricher turns recording on; see [Configure tracing](recipes/02-configure-tracing.md#how-it-works) and [Send spans to a backend or the console](recipes/03-export-spans.md). An HTTP call of your own carries the trace only when you [inject it](03-spans-and-trace-context.md#inject-and-extract).

## Related packages

- [`@spinajs/tenancy`](../tenancy/README.md): the tenant scope whose id `SpinaAttr.Tenant` names.
- [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md): sets `SpinaAttr.Tenant` on every span from that scope.
- [`@spinajs/log`](../log/12-async-context-and-tracing.md): the same tenant as the `Tenant` field of log lines.
- [`@spinajs/telemetry-otel`](../telemetry-otel/README.md): sends the spans to a backend over OTLP/HTTP.

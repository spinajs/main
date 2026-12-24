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

## Related packages

- [`@spinajs/tenancy`](../tenancy/README.md): the tenant scope whose id `SpinaAttr.Tenant` names.
- [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md): sets `SpinaAttr.Tenant` on every span from that scope.
- [`@spinajs/log`](../log/12-async-context-and-tracing.md): the same tenant as the `Tenant` field of log lines.
- [`@spinajs/telemetry-otel`](../telemetry-otel/README.md): tracing service and span processors.

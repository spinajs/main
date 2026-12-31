# Continue a trace across a process boundary

One user action often crosses several processes: an API calls a pricing service, a worker reads a stream. With the W3C `traceparent` header carried across each hop, the backend shows the whole action as one trace. SpinaJS already does this for inbound HTTP requests and for queue messages; this recipe covers the hops you write yourself.

## When to use

- Your code calls another service over HTTP with `fetch` or another client.
- Your code reads work from a channel SpinaJS does not trace: a Redis stream, a webhook from your own worker, a child process message.
- You need the current trace id outside a span: in an error body, a support ticket, a database row.

## What you need

- Packages: `@spinajs/tracing`, `@opentelemetry/api` (`context`, `ROOT_CONTEXT`, `SpanKind`).
- Tracing enabled (the default); no span processor is needed. With `tracing.enabled: false` there is no active context: `extractTraceContext()` still works, but `injectTraceContext(headers)` writes nothing unless you pass the context you extracted, `injectTraceContext(headers, parent)`.

## Steps

1. **Outgoing call.** Wrap the call in a CLIENT span and write the context into the request headers with `injectTraceContext(carrier)`. Inside `withSpan`, the active context holds the CLIENT span, so the receiver becomes its child.

```ts sample
import { SpanKind } from '@opentelemetry/api';
import { injectTraceContext, withSpan } from '@spinajs/tracing';

interface ShippingQuote {
  carrier: string;
  cents: number;
}

export async function requestShippingQuote(orderId: number): Promise<ShippingQuote> {
  return withSpan('shipping.quote', { kind: SpanKind.CLIENT, attributes: { 'order.id': orderId } }, async () => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    // Adds traceparent, plus tracestate and baggage when the context has them.
    injectTraceContext(headers);

    const res = await fetch('http://shipping.internal/quotes', { method: 'POST', headers, body: JSON.stringify({ orderId }) });
    if (!res.ok) {
      throw new Error(`shipping quote failed with ${res.status}`);
    }
    return (await res.json()) as ShippingQuote;
  });
}
```

2. **Incoming work.** Read the context from the message headers with `extractTraceContext(carrier, ROOT_CONTEXT)`, make it active with `context.with`, and handle the message in a CONSUMER span.

```ts sample
import { ROOT_CONTEXT, SpanKind, context } from '@opentelemetry/api';
import { extractTraceContext, withSpan } from '@spinajs/tracing';

interface StreamEntry {
  id: string;
  headers: Record<string, string>;
  body: string;
}

export async function handleEntry(entry: StreamEntry, handler: (body: string) => Promise<void>): Promise<void> {
  // ROOT_CONTEXT: an entry without traceparent starts its own trace instead of joining the polling loop's.
  const parent = extractTraceContext(entry.headers, ROOT_CONTEXT);

  await context.with(parent, () =>
    withSpan('process stream-entry', { kind: SpanKind.CONSUMER, attributes: { 'messaging.message.id': entry.id } }, () => handler(entry.body)),
  );
}
```

3. **The producing side** of that stream writes the headers with `injectTraceContext(headers)` when it adds an entry, as in step 1.

## How it works

1. `injectTraceContext(carrier, ctx = context.active())` writes `traceparent` (and `tracestate`, `baggage` when present) into the plain object you pass.
2. `extractTraceContext(carrier, base = context.active())` returns `base` with the remote span context from `carrier`. A missing or malformed header returns `base` unchanged.
3. Both use the global propagator, which `@spinajs/tracing` registers as W3C trace context plus W3C baggage. When none is registered (tracing disabled, a unit test without a provider), they use the same W3C propagator directly. A propagator that an external SDK registered wins.
4. `context.with(ctx, fn)` makes `ctx` active for `fn` and everything it awaits; `withSpan` inside it takes the remote span as parent.

The HTTP server does steps 2 to 4 for every request (see [Request storage and tracing](../../http/19-request-storage-and-tracing.md)), and the queue does both sides for every message (see [Message ids and headers](../../queue/13-message-ids-and-headers.md#trace-headers)).

## Variations

- **The current ids without a span.** `activeTraceIds()` returns `{ traceId, spanId, sampled }` of the active local span, or `undefined` when there is none or only a remote parent. Show the trace id in an error body, so support can find the trace.

  ```ts sample
  import { activeTraceIds } from '@spinajs/tracing';

  export function supportReference(): string {
    return activeTraceIds()?.traceId ?? 'none';
  }
  ```

- **A header value from ids.** `traceparentOf({ traceId, spanId, sampled })` returns `00-<traceId>-<spanId>-01` (or `-00` when not sampled).
- **Ids for a hop you do not record.** `childTraceIds(parentContext)` mints a new span id in the parent's trace, or a new trace when the context has none. The result is never sampled. Pair it with `traceparentOf()` to stamp a stored row or an outgoing message without starting a span.
- **A late or repeated job.** For work that runs long after the request that scheduled it, start a new trace that links to the old one instead of growing it: `withSpan('process nightly-report', { root: true, links: [{ context: spanContext }] }, fn)`, where `spanContext` is `trace.getSpanContext(parent)` of `@opentelemetry/api`. The queue does the same for delayed and cron messages.

## Pitfalls

- **Extracting into the active context.** Without the `ROOT_CONTEXT` argument, an entry with no `traceparent` joins whatever trace is active in the loop that reads it, and one trace grows for hours.
- **A `Headers` object as carrier.** Both helpers take a plain `Record`. Build the record first, then pass it to `fetch`.
- **Propagating to third parties.** `traceparent` and `baggage` go to whoever receives the request. Do not inject them into calls to external APIs that should not see your trace ids, and never put personal data in baggage.
- **Injecting outside the span.** `injectTraceContext()` called before `withSpan` names the caller's span as parent, and the CLIENT span you started afterwards is not linked to the remote side.

## See also

- [Spans and trace context](../03-spans-and-trace-context.md)
- [Trace a unit of work with `withSpan`](01-trace-your-own-code.md)
- [Configure tracing: service name and sampling](02-configure-tracing.md)
- [Message ids and headers](../../queue/13-message-ids-and-headers.md)
- [Async context and tracing](../../log/12-async-context-and-tracing.md)

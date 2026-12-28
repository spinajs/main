# Spans and trace context

The functions you call to start spans, read the current trace ids and carry a trace into another process. Step-by-step use is in [Trace a unit of work](recipes/01-trace-your-own-code.md) and [Continue a trace across a process boundary](recipes/04-propagate-trace-context.md).

## Spans

| Function | What it does |
| --- | --- |
| `withSpan(name, options, fn, recordError?)` | Runs `fn(span)` with a new span active, ends the span, returns the result as a promise. An error is recorded with `recordError` (default `markSpanErrorType`) and rethrown unchanged. |
| `tracer()` | The OpenTelemetry tracer of the framework, for spans you end yourself. It is named `TRACER_NAME` (`'@spinajs'`) and has the version `VERSION`, the version of this package, or `'unknown'` in a [bundle](02-provider-sampling-and-processors.md#bundled-applications). |
| `markSpanErrorType(span, error)` | Status ERROR and `error.type`, both the error's class name. No message. |
| `markSpanError(span, error)` | Status ERROR with the error's message, and an `exception` event with message and stack. |
| `errorTypeOf(error)` | The class name of an `Error`, else `typeof error` |

Call `tracer()` where you start the span rather than keeping the result: `resetTracing()` in tests replaces the provider.

## The current trace ids

`TraceIds` is `{ traceId: string; spanId: string; sampled: boolean }`.

| Function | Returns |
| --- | --- |
| `activeTraceIds()` | The ids of the active span of this process; `undefined` outside a span, with tracing off, and when only a remote parent is active |
| `childTraceIds(parentContext)` | A new span id in the parent's trace, or a new trace when the context has none. `sampled` is always `false`: no span exists for these ids. |
| `traceparentOf(ids)` | The `traceparent` header value for the ids |

`sampled` is `false` in id-only mode, so do not use it to decide whether a trace id is worth keeping.

## The trace id outside HTTP

In a queue handler, a scheduler step, a workflow step and a socket command, `activeTraceIds()` returns the current `{ traceId, spanId, sampled }`, and `undefined` outside any span. Code that stamps a row with a trace id reads it there, not from the HTTP request store, which those handlers do not have.

```ts sample
import { activeTraceIds } from '@spinajs/tracing';

export function auditFields(): { TraceId: string | null } {
  return { TraceId: activeTraceIds()?.traceId ?? null };
}
```

## Inject and extract

| Function | What it does |
| --- | --- |
| `injectTraceContext(carrier, ctx = context.active())` | Writes `traceparent`, and `tracestate` and `baggage` when the context has them, into a plain object |
| `extractTraceContext(carrier, base = context.active())` | Returns `base` with the remote span of the carrier as parent; `base` itself when the header is missing or malformed |

Both use the propagator registered with the OpenTelemetry API, and the W3C one when none is.

With tracing off there is no active context, so `injectTraceContext(headers)` writes nothing. A proxy or worker that must forward the trace in that case too passes the context by hand:

```ts sample
import { ROOT_CONTEXT, context } from '@opentelemetry/api';
import { activeTraceIds, extractTraceContext, injectTraceContext } from '@spinajs/tracing';

export function forwardHeaders(inbound: Record<string, string>): Record<string, string> {
  const outbound: Record<string, string> = {};
  // Inside a span: that span. With tracing off: the caller's trace, unchanged.
  injectTraceContext(outbound, activeTraceIds() ? context.active() : extractTraceContext(inbound, ROOT_CONTEXT));
  return outbound;
}
```

## Where the active span follows your code

The active span lives in an `AsyncLocalStorage`. It is still active after an `await`, in a timer or promise callback created inside the span, and in every function those call.

| Boundary | What happens |
| --- | --- |
| HTTP request | `@spinajs/http` continues an inbound `traceparent` and keeps the server span active for the middlewares, the action and the listeners on `req` and `res` |
| Queue message | `@spinajs/queue` puts the context into the message headers and continues it in the consumer; see [Child or link](04-framework-spans.md#child-or-link) |
| Scheduler run, workflow activation, socket command | The package starts a span for it; see [Where each span comes from](04-framework-spans.md#where-each-span-comes-from) |
| A listener on an `EventEmitter` | Runs in the context of the code that calls `emit()`, not of the code that added it. Wrap it: `emitter.on('row', context.bind(context.active(), onRow))`. |
| A worker thread or child process | Nothing is carried over. Send the headers of `injectTraceContext()` with the message. |
| Another service, a Redis stream, a webhook | Inject and extract yourself |

## What must not go into an attribute

A span processor exports attributes as they are, usually to a system more people can read than the database. Keep these out of attributes, span names, events and baggage:

- passwords, tokens, cookies, API keys and authorization headers;
- personal data: e-mail addresses, names, phone numbers, IP addresses;
- request and response bodies, form values, URLs with a query string or a token in the path;
- SQL parameters, and the message of a driver or validation error, which repeats them.

Put ids, counts, states and class names there. The framework's own spans follow the same rule: `url.path` is the route template, `db.query.text` has its literals replaced, and an error is named by its class.

## Related

- [Span attribute names](01-span-attributes.md): the `spina.*` keys.
- [Async context and tracing](../log/12-async-context-and-tracing.md): the ids on log lines.

# Framework spans

The spans SpinaJS starts by itself: what one request looks like as a trace, which package starts each span, when a span is a child and when it is a link, and how a failure is recorded. To start spans of your own, see [Spans and trace context](03-spans-and-trace-context.md).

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

The attributes each span carries are listed in [Span attribute names](01-span-attributes.md). Transaction control statements (`BEGIN`, `COMMIT`, `ROLLBACK`, savepoints) get no span.

## Child or link

A span is a child when the work it measures is part of the work that started it. Work that runs later, on its own schedule, starts a new trace with a link back:

- **Queue consumer.** The `process` span of an ordinary message is a child of `publish`. The `process` span of a delayed, repeating or cron message is a root span linked to `publish`: the delivery outlives the trace that scheduled it, and a repeating message would make that trace endless.
- **Outbox relay.** The relay's `publish` is a root span linked to the emit's `create`: the relay sends long after the request, and belongs to no caller. The message keeps the headers of `create`, so the consumer stays a child of `create`.
- **Scheduler.** An attempt the scheduler loop claims gets a root `run` span, because the loop claims it long after whatever queued it. An inline run executes inside the call that started it, so its `run` span is that caller's child. Either way, a retry links to the attempt before it, and a resumed run links to the last attempt of the run it resumes.
- **Workflow.** Each activation's `workflow` span is a root span linked to the trace that started the instance: activations run on the engine loop, after the start call returned.

## Errors

Every framework span records a failure by its class only: `error.type` is the error's class name, the status is ERROR with the class name as its message, and there is no `exception` event. Three spans follow the OpenTelemetry HTTP conventions instead: the HTTP SERVER span sets `error.type` to the status code on a 5xx (ERROR, no message) and to `aborted` when the client left before the reply; a `route` span whose error was answered with a 4xx gets `error.type` only, without ERROR status; a `socket` span uses the reply's wire error code (`internal`, `not_found`, ...). None of them carries the error's message. A driver error embeds the statement's parameters in its message, and a validation error the payload. The message is in the log line, which has the same `traceId`. A span of your own keeps the message when you pass `markSpanError` to `withSpan`; see [Trace a unit of work](recipes/01-trace-your-own-code.md#variations).

A `process` span whose delivery ended in `RedeliverLater` has no ERROR status: it carries `spina.queue.redelivery: true`, because the handler or the queue asked for the message again, which is not a failure.

## Spans that never end

A span that never ends is never exported. Two framework spans can stay open:

- A streamed select read with `next()` by hand and dropped without `return()`. `for await` always calls `return()`. See [Query spans](../orm/13-observability-and-resilience.md#query-spans).
- A scheduler or workflow step whose body never settles after the run was aborted.

The span above them still ends, so the trace shows the parent without that child.

## Related

- [Span attribute names](01-span-attributes.md): the `spina.*` keys on these spans.
- [Request storage and tracing](../http/19-request-storage-and-tracing.md): the server span of an HTTP request.
- [Slow queries](../orm/13-observability-and-resilience.md#slow-queries): `db.Explain` keeps the statements of slow builders and their plans under the fingerprint a `db.query` span carries as `spina.db.fingerprint`.

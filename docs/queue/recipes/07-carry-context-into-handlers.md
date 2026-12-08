# Carry request context into job and event handlers

A worker runs a job long after the request that emitted it, in another process. Logs lose the request's correlation id, and code that reads "the current locale" or "the current user" finds nothing. A `QueueMessageHook` fixes that in one place: it stamps the context onto every outgoing message and restores it around every handler.

## When to use

- Logs of a job must carry the correlation id of the request that queued it.
- Handlers need ambient context the emitter had: a locale, a feature-flag cohort, a request source.
- You want one place for cross-cutting handler code: timing, slow-handler warnings, refusing emits during maintenance.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/di`.
- The hook module imported in every process that emits or consumes.

## Steps

1. Extend `QueueMessageHook` and register it with `@Injectable(QueueMessageHook)`.
2. In `beforeEmit(message)`, write the context into `message.Headers`. Headers travel with the message on every transport.
3. In `aroundHandle(message, next)`, read the headers back, set up the context, and call `next()` inside it, once. Return its result.
4. Read the context anywhere in the handler as you do in the request.

```ts sample
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@spinajs/di';
import { IQueueMessage, Job, QueueJob, QueueMessageHook } from '@spinajs/queue';

export interface RequestContext {
  correlationId: string;
  locale: string;
}

// set by your HTTP middleware for each request
export const requestContext = new AsyncLocalStorage<RequestContext>();

@Injectable(QueueMessageHook)
export class RequestContextHook extends QueueMessageHook {
  public beforeEmit(message: IQueueMessage): void {
    const ctx = requestContext.getStore();
    message.Headers = {
      ...message.Headers,
      'x-correlation-id': message.Headers?.['x-correlation-id'] ?? ctx?.correlationId ?? randomUUID(),
      'x-locale': ctx?.locale ?? 'en',
    };
  }

  public aroundHandle<T>(message: IQueueMessage, next: () => Promise<T>): Promise<T> {
    const ctx: RequestContext = {
      correlationId: message.Headers?.['x-correlation-id'] ?? randomUUID(),
      locale: message.Headers?.['x-locale'] ?? 'en',
    };
    return requestContext.run(ctx, next);
  }
}

@Job()
export class SendInvoiceEmail extends QueueJob {
  public InvoiceId: number;

  public async execute() {
    const ctx = requestContext.getStore();
    console.log(`[${ctx?.correlationId}] invoice ${this.InvoiceId} mailed in ${ctx?.locale}`);
    return { sent: true };
  }
}

// inside a request handled under requestContext.run({ correlationId: 'req-42', locale: 'pl' }, ...)
export async function mailInvoice(invoiceId: number) {
  return SendInvoiceEmail.emit({ InvoiceId: invoiceId });
}
// worker log: [req-42] invoice 7 mailed in pl
```

## How it works

```mermaid
sequenceDiagram
  participant Req as Request
  participant Hook as RequestContextHook
  participant Broker
  participant Job as SendInvoiceEmail
  Req->>Hook: beforeEmit(message)
  Hook->>Broker: message with x-correlation-id and x-locale
  Broker->>Hook: aroundHandle(message, next)
  Hook->>Job: next() inside requestContext.run
  Job-->>Hook: result
```

- `DefaultQueueService` resolves every registered `QueueMessageHook` on each emit and each handled message, so a hook registered late still applies.
- On handling, the hooks nest: the lowest `order` is outermost. On emit they run in reverse, so the outermost hook writes last.
- The chain wraps a job's `execute()`, a job's `onFailed()` and the `callback` given to `consume()`, each separately.
- A hook that throws in `beforeEmit()` rejects `emit()`, and nothing is sent. One that throws around `execute()` fails the job through the normal retry path.

Ordering rules and the shipped hooks: [Message hooks](../06-message-hooks.md).

## Variations

- **Run jobs as the user who queued them.** `@spinajs/authz-queue` ships `AuthzQueueHook`: it stamps the principal as `message.Initiator` and runs the handler as the initiator or as `SYSTEM`, per `@Job({ runAs })`. The initiator also becomes the owner of the job row.
- **Carry the tenant.** `@spinajs/tenancy/queue` ships `TenantQueueHook`: it writes the `x-spinajs-tenant` header and runs the handler in that tenant, per `@Job({ tenancy })`.
- **Refuse emits during maintenance.** Throw from `beforeEmit()` in a hook with a high `order`, so it runs before every other hook on emit; see the example in [Message hooks](../06-message-hooks.md#examples).
- **Context for the queue's own queries.** The job-row reads and writes run outside the message hooks. Wrap them with a `QueueTrackingHook`, for example to run them unscoped or to retry on a deadlock; see [Tracking hooks](../07-tracking-hooks.md).

## Pitfalls

- **`aroundHandle()` must call `next()` once and return its result.** Not awaiting it, or dropping its value, loses the job's `Result` and its errors.
- **Do not trust headers for security.** Anyone who can publish to the broker can write any header. Check identity against the job row or a signature, as `AuthzQueueHook` does.
- **`beforeEmit()` sees a plain object for the static `emit()`**, not a message instance. Read `@Job()` options with `jobOptions(message)` in `aroundHandle()` instead.
- **A `@NewInstance()` or factory hook is built on every pass through a chain**: on every emit and around every `execute()`, `consume()` callback and `onFailed()`. Register a plain singleton class unless the hook needs a fresh instance per message.
- **Header values are strings.** Serialise anything else yourself.

## See also

- [Message hooks](../06-message-hooks.md)
- [Message ids and headers](../13-message-ids-and-headers.md)
- [Tracking hooks](../07-tracking-hooks.md)
- [Run a background job and track its progress](01-run-a-background-job.md)

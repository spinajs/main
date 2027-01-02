# Message hooks

A `QueueMessageHook` runs code before every emit and around every message handler. Use it to stamp data on outgoing messages (who sent it, a correlation id, a tenant) and to restore context while the consumer handles them. Several hooks can be registered; they form a chain.

## How it works

Emitting, in `DefaultQueueService.emit(message)`:

1. It resolves `Array.ofType(QueueMessageHook).for(target)` from DI, where `target` is an `IQueueMessageTarget` with `phase` `'emit'`: only the hooks whose registration has no `when`, or a `when` that accepts the message, are built (see [Registering for some messages](#registering-for-some-messages)).
2. It awaits `hook.beforeEmit(message)` for each hook, in the reverse of the handling chain: the highest `order` first, and among hooks of one order the last registered first. The outermost hook on handling writes last, so what it restores is what it stamped. A hook may change the message.
3. A hook that throws rejects `emit()`; no transport sees the message.

Handling, in the consumer built by `DefaultQueueService.consume()`:

1. It resolves `Array.ofType(QueueMessageHook).for(target)` again, on every call, with `phase` `'handle'`.
2. It nests the hooks: the hook of the lowest `order` is outermost (among equals, the first registered), the last one calls the real work.
3. The chain wraps, each separately: a job's `execute()`, a job's `onFailed()`, and the `callback` given to `consume()`.
4. `message` is the hydrated message instance, so `jobOptions(message)` and `message.Initiator` are available.
5. A hook that throws in a job's `execute()` chain fails the job through the normal failure path (see [Job tracking](03-job-tracking.md#how-it-works)).

Relaying, in the [outbox relay](10-outbox.md#the-relay): Before the relay publishes a stored message it asks every `QueueMessageHook` (`beforeRelay`); a hook that answers `false` has the row deleted instead. `@spinajs/tenancy/queue` answers `false` for a message of a tenant that is deleting or deleted. The list is resolved with `phase` `'relay'`; the first `false` decides, and a hook that rejects counts as a failed publish, retried after the backoff.

```mermaid
sequenceDiagram
  participant Service as DefaultQueueService
  participant H1 as first hook
  participant H2 as second hook
  participant Job
  Service->>H1: aroundHandle(message, next)
  H1->>H2: next()
  H2->>Job: next() = execute(progress)
  Job-->>H2: result
  H2-->>H1: result
  H1-->>Service: result
```

## API

| Export | Kind | Meaning |
| --- | --- | --- |
| `QueueMessageHook` | abstract class | `beforeEmit(message): void \| Promise<void>`; `aroundHandle<T>(message, next: () => Promise<T>): Promise<T>`; `beforeRelay(message): Promise<boolean>` (default `true`), asked by the [outbox relay](10-outbox.md#the-relay); `order: number` (default `0`), its place in the chain |
| `IQueueMessageTarget` | interface | `name`, `type`, `phase: 'emit' \| 'handle' \| 'relay'`: what the `when` of a hook registration is asked about |
| `IQueueInitiator` | interface | `type`, `id`, optional `ceiling`: the shape a hook writes to `message.Initiator` |
| `JobOptions` | interface | `runAs?: 'initiator' \| 'system'`, `access?`, `reason?`, `resource?`, `tenancy?: 'carry' \| 'required' \| 'none'`: the `@Job()` options a hook interprets |
| `jobOptions(message)` | function | the options of the message's own class; an unknown `runAs` or `tenancy` is left out |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Message hook | `QueueMessageHook`, a list resolved with `Array.ofType(QueueMessageHook).for(target)` on every emit and handle, holding the hooks whose `when` accepts the message; each hook is a singleton | none: with no hooks, messages pass unchanged | `AuthzQueueHook` (`@spinajs/authz-queue`): stamps the current principal as `Initiator` and runs the handler as the initiator, as `SYSTEM`, or unattended, from `@Job({ runAs })`, order `-50`. `TenantQueueHook` (`@spinajs/tenancy/queue`): carries the tenant scope in the `x-spinajs-tenant` header and runs the handler in it, from `@Job({ tenancy })`, order `-100` | `@Injectable(QueueMessageHook)` on your class, or `DI.register(MyHook).as(QueueMessageHook)`; `@Injectable(QueueMessageHook, { when })` for some messages only. Remove one with `DI.unregister(TheirHook)`. Extend a shipped hook by subclassing it and registering the subclass instead |

### Message hook: custom implementation

Implement both methods; `aroundHandle()` must call `next()` once and return its result. Set `order` to place your hook: a hook that establishes context (identity, tenant) takes a lower order than the hooks that use it. Among hooks of one order, the first registered is further out. On emit the chain runs backwards, so `TenantQueueHook` (`-100`) and `AuthzQueueHook` (`-50`) write `x-spinajs-tenant` and `Initiator` after every hook of a higher order, which includes every hook of the default order `0`, whatever the import order. A hook of a higher order therefore cannot read those fields in `beforeEmit()`: read the ambient tenant or principal instead. Hooks are resolved per call, so a hook registered after `QueueService` was created still applies.

This hook carries a correlation id from the request that emitted a message to the worker that handles it, through `AsyncLocalStorage`.

```ts sample
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@spinajs/di';
import { IQueueMessage, QueueMessageHook } from '@spinajs/queue';

export const correlation = new AsyncLocalStorage<{ id: string }>();

type CorrelatedMessage = IQueueMessage & { CorrelationId?: string };

@Injectable(QueueMessageHook)
export class CorrelationIdHook extends QueueMessageHook {
  public beforeEmit(message: CorrelatedMessage): void {
    message.CorrelationId ??= correlation.getStore()?.id ?? randomUUID();
  }

  public aroundHandle<T>(message: CorrelatedMessage, next: () => Promise<T>): Promise<T> {
    return correlation.run({ id: message.CorrelationId ?? randomUUID() }, next);
  }
}

// anywhere in the handler: correlation.getStore()?.id is the emitting request's id
export function currentCorrelationId(): string | undefined {
  return correlation.getStore()?.id;
}
```

### Registering for some messages

A registration can carry a condition on the message: `@Injectable(QueueMessageHook, { when })` or `DI.register(MyHook).as(QueueMessageHook, { when })`. `when` gets an `IQueueMessageTarget` and runs before the hook is built, once per emit and once per pass through the handling chain (around `execute()`, around the `consume()` callback, around `onFailed()`), so a hook no message asks for is never constructed, and a message it ignores costs only the condition.

| `IQueueMessageTarget` member | Meaning |
| --- | --- |
| `name` | The message class name, as `message.Name`. |
| `type` | `QueueMessageType.Job` or `QueueMessageType.Event`. |
| `phase` | `'emit'`: the list runs `beforeEmit()`; `'handle'`: it runs `aroundHandle()`; `'relay'`: the outbox relay asks `beforeRelay()`. One registration serves all three, so a hook that only acts while handling can say so here; a `when` that names other phases leaves the hook out of the relay. |

```ts sample
import { Injectable } from '@spinajs/di';
import { IQueueMessage, IQueueMessageTarget, Job, QueueJob, QueueMessageHook } from '@spinajs/queue';

@Job()
export class SendInvoice extends QueueJob {
  public async execute(): Promise<void> {
    // send it
  }
}

// Built when the first SendInvoice is handled; it runs neither on emit nor for any other message.
@Injectable(QueueMessageHook, { when: (t: IQueueMessageTarget) => t.phase === 'handle' && t.name === SendInvoice.name })
export class InvoiceTimingHook extends QueueMessageHook {
  public beforeEmit(): void {}

  public async aroundHandle<T>(message: IQueueMessage, next: () => Promise<T>): Promise<T> {
    const started = Date.now();
    try {
      return await next();
    } finally {
      console.log(`${message.Name} took ${Date.now() - started} ms`);
    }
  }
}
```

Put in `when` what is fixed for a message class: its name, its type, the phase, a registry filled when the class is declared. Keep in the hook what exists only at run time: the message's fields (`Initiator`, `Headers`), the ambient principal or tenant, and the hook's own configuration, which `when` cannot see because the instance does not exist yet. The order of the hooks a message gets is the one described above; a hook left out by its `when` takes no place in it.

A `when` that throws fails the step that asked it, as a throwing hook would: on emit, `emit()` rejects and no transport sees the message; around `execute()` or the `consume()` callback, the attempt fails and is retried or dead-lettered; around `onFailed()` the error is only logged, so `onFailed()` does not run.

## Important behaviour

- **The queue never sets `Initiator`.** Without a hook that stamps it, jobs have no initiator and their rows have `InitiatorType` and `InitiatorId` null.
- **`runAs` does nothing without a hook.** `@Job({ runAs })` is metadata for a hook such as `AuthzQueueHook`.
- **`beforeEmit()` sees the object passed to `emit()`.** For the static `emit()` this is a plain object, so `jobOptions(message)` returns `{}` there; read `runAs` in `aroundHandle()`.
- **`@Job()` options are not inherited.** `jobOptions(message)` reads the message's own class, so a subclass without a `@Job({ tenancy })` of its own is `carry`, even when its parent is `required`. Repeat the options on every job class that needs them.
- **A job with a `consume()` callback goes through the chain twice**: once around `execute()`, once around the callback. A failed job goes through it a third time around `onFailed()`.
- **A `@NewInstance()` or factory hook is built on every pass through a chain**: on every emit, and on every pass through the handling chain (around `execute()`, around the `consume()` callback, around `onFailed()`). The list is resolved for a message, and such a list includes `@NewInstance()` and factory registrations. Register a plain singleton class unless the hook needs a fresh instance per message.
- **Hook errors are not swallowed**, except around `onFailed()`, where they are logged.

## Best practices

- Keep `beforeEmit()` to data that survives JSON: the transport serialises the message.
- Do not trust message fields in `aroundHandle()` that any emitter can set; check them against the job row or a signature. `AuthzQueueHook` drops a caller-supplied `Initiator` in `beforeEmit()` for this reason.
- Put hooks that establish context (identity, tenant) before hooks that use it, by a lower `order`.

## Patterns and antipatterns

```ts
// Don't: next() is never awaited inside the timing, and its result is dropped
public async aroundHandle<T>(message: IQueueMessage, next: () => Promise<T>): Promise<T> {
  const started = Date.now();
  next();
  console.log(`${message.Name} took ${Date.now() - started} ms`);
  return undefined as T;
}

// Do
public async aroundHandle<T>(message: IQueueMessage, next: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    return await next();
  } finally {
    console.log(`${message.Name} took ${Date.now() - started} ms`);
  }
}
```

## Examples

### Warn about slow handlers and refuse emits during maintenance

```ts sample
import { DI } from '@spinajs/di';
import { IQueueMessage, QueueMessageHook } from '@spinajs/queue';

export class MaintenanceGuardHook extends QueueMessageHook {
  public static Enabled = false;

  // the highest order runs first in beforeEmit, before any other hook changes the message
  public override readonly order: number = 1000;

  public beforeEmit(message: IQueueMessage): void {
    if (MaintenanceGuardHook.Enabled) {
      throw new Error(`Queue is in maintenance, ${message.Name} was not sent`);
    }
  }

  public aroundHandle<T>(_message: IQueueMessage, next: () => Promise<T>): Promise<T> {
    return next();
  }
}

export class SlowHandlerHook extends QueueMessageHook {
  protected ThresholdMs = 5000;

  public beforeEmit(): void {}

  public async aroundHandle<T>(message: IQueueMessage, next: () => Promise<T>): Promise<T> {
    const started = Date.now();
    try {
      return await next();
    } finally {
      const took = Date.now() - started;
      if (took > this.ThresholdMs) {
        console.warn(`${message.Name} handler took ${took} ms`);
      }
    }
  }
}

DI.register(MaintenanceGuardHook).as(QueueMessageHook);
DI.register(SlowHandlerHook).as(QueueMessageHook);
```

## Related

- [Events and jobs](01-events-and-jobs.md): `@Job({ runAs })` and the emit and consume flows.
- [Job tracking](03-job-tracking.md): how `Initiator` becomes the row owner.
- [Tracking hooks](07-tracking-hooks.md): the other hook, around the queue's own database queries.
- [Multiple implementations](../di/06-multiple-implementations.md): `Array.ofType`, registration order and lists for a context.
- `TenantQueueHook` of `@spinajs/tenancy/queue`: the hook that carries the tenant with a message.

# Check in tests what your code records

An audit event is part of a feature's contract: "a refund records `invoice.refund` with the amount, by the signed-in user". `@spinajs/audit/testing` gives a memory store that keeps every event and an `AuditContext` you set per test, so a test asserts on the events without a database, and can make the store fail to check what a rejecting trail does to the caller.

## When to use

- A feature must record a specific event, and a refactor must not lose it.
- You check the stamped actor, the impersonator or the trace id of an event.
- You check that an action is refused when its audit write fails.

## What you need

- Packages: `@spinajs/audit`, `@spinajs/testing` (dev dependency), mocha and chai
- The code under test records through `audit().record()`, directly or through a producer

## Steps

1. Import `@spinajs/audit/testing`. It registers `MemoryAuditStore`; name it as the store of every trail the code writes to. `TestAuditContext` is not registered by the import: register it as the `AuditContext`.

2. Reset the store before each test: its events live in the module, not in the container.

3. Set `TestAuditContext.who` to the identity of the call, run the code, and read `MemoryAuditStore.events(trail)`. Call `audit().flush()` first for a `continue` trail, whose writes are deferred.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { AuditContext, AuditWriteFailed, audit } from '@spinajs/audit';
import { MemoryAuditStore, TestAuditContext } from '@spinajs/audit/testing';
import { useTestApp } from '@spinajs/testing';

async function refund(invoiceId: string, amount: number): Promise<void> {
  await audit().record({ kind: 'action', action: 'invoice.refund', subject: { type: 'invoice', id: invoiceId }, data: { amount } }, { trail: 'billing' });
  await audit().record({ kind: 'action', action: 'invoice.refund-mail-sent', subject: { type: 'invoice', id: invoiceId } });
}

describe('refund', () => {
  useTestApp({
    config: {
      audit: {
        trails: {
          default: { store: 'MemoryAuditStore' },
          billing: { store: 'MemoryAuditStore', onFailure: 'reject', retry: { attempts: 1 } },
        },
      },
    },
    register: (container) => container.register(TestAuditContext).as(AuditContext),
  });

  beforeEach(() => {
    MemoryAuditStore.reset();
    TestAuditContext.reset();
  });

  it('records the refund by the acting user', async () => {
    Object.assign(TestAuditContext.who, { actor: 'user:7', onBehalfOf: 'user:admin' });

    await refund('42', 120);

    const [event] = MemoryAuditStore.events('billing');
    expect(event).to.include({ kind: 'action', action: 'invoice.refund', outcome: 'ok', actor: 'user:7', onBehalfOf: 'user:admin' });
    expect(event.subject).to.deep.equal({ type: 'invoice', id: '42' });
    expect(event.data).to.deep.equal({ amount: 120 });
  });

  it('writes the default trail in the background', async () => {
    await refund('42', 120);
    expect(MemoryAuditStore.events('default')).to.have.length(0);

    await audit().flush();
    expect(MemoryAuditStore.events('default').map((e) => e.action)).to.deep.equal(['invoice.refund-mail-sent']);
  });

  it('stops the refund when its event cannot be stored', async () => {
    MemoryAuditStore.failNext(1);

    let failure: unknown;
    await refund('42', 120).catch((err: unknown) => (failure = err));

    expect(failure).to.be.instanceOf(AuditWriteFailed);
    expect(MemoryAuditStore.events()).to.have.length(0);
  });
});
```

## How it works

- `MemoryAuditStore` is an `AuditStore` registered by name, like `TableAuditStore`, so a trail switches to it by configuration alone. It keeps events in memory with one `seq` for every trail, and its reader answers `of()`, `byActor()`, `since()` and `forget()` like a table trail, so code that reads the trail works in the test too.
- `TestAuditContext` answers `actor`, `onBehalfOf`, `traceId` and `origin` from its static `who`; `reset()` puts back `actor: 'system:test'` and clears the rest. Without it the events are stamped from the request store, which a unit test does not fill.
- `failNext(count)` makes the next `count` appends reject. The trail above has `retry: { attempts: 1 }`, so one failure is final; with the default three attempts the second try would store the event.
- `useTestApp` gives each test a fresh container and the configuration you pass, so one test's trails and context do not reach the next. See [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md).

## Variations

- **Transactional writes.** `MemoryAuditStore` takes `mode: 'transactional'`. `MemoryAuditStore.appends()` lists every successful append with the `transaction` it was handed, so a test checks that the event went into the caller's transaction. Nothing commits or rolls back in memory.
- **Confirmed writes in the caller's context.** `MemoryAuditStore.joinCaller()` makes it answer `joinsCaller` with `true`, as the table store does on sqlite while a transaction is open.
- **A store that counts or delays.** Extend `MemoryAuditStore`, register the subclass with `container.register(CountingStore).as(AuditStore)` in `register`, and name `CountingStore` as the trail's store. Subclasses share the module's events.
- **Producers.** The same set-up checks producer events: a test of a controller with `Audit`, or of a job with `@Audited`, reads them from `MemoryAuditStore.events()`.

## Pitfalls

- **Forgetting `reset()`.** The events and the queued failures outlive the test app; reset them in `beforeEach`.
- **Asserting a deferred event without `flush()`.** A `continue` trail writes about one second later; `audit().flush()` writes the buffer now. Disposing the app also flushes it.
- **Real database rules are not checked.** The service still refuses inputs wider than the columns, but the memory store has no collation, no transactions and no tenancy refusal. Run the trail against a real table in an integration test when those matter.

## See also

- [Record who did what in your own code](01-record-your-own-events.md)
- [Custom stores and sinks](../10-custom-stores-and-sinks.md)
- [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md)

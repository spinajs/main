# Guard a long operation with its lease

A nightly export uploads a day of orders to a partner in batches and takes minutes. While it runs, the key is held by a lease that the service renews; if the renewals stop working, another replica may start the same export. Pass the `signal` of `run()` into the work so it stops when the lease is lost, and report an unconfirmed upload as `IdempotencyOutcomeUnknown` so a retry waits for the lease instead of uploading at once.

## When to use

- The guarded work takes longer than a few seconds: exports, imports, report builds, calls to slow partners.
- Several replicas may pick up the same work, and two runs at once would send data twice.
- A remote call can time out after the remote side already acted.

## What you need

- Packages: `@spinajs/idempotency`
- The setup of [Run an operation once per key](01-run-an-operation-once.md#what-you-need)

## Steps

1. Pass `signal` to everything that can take long, and check it between steps. It aborts with `IdempotencyLeaseLost` when the lease is lost.

2. Turn a timeout of a call whose effect you cannot see into `IdempotencyOutcomeUnknown`. Any other error releases the key at once.

3. Pick the lease for this call with `lease` when the default `idempotency.lease` (`30s`) does not fit.

```ts sample
import { DI } from '@spinajs/di';
import { IdempotencyLeaseLost, IdempotencyOutcomeUnknown, IdempotencyService } from '@spinajs/idempotency';

export interface ExportResult {
  day: string;
  rows: number;
}

declare function readOrderBatches(day: string): AsyncIterable<object[]>;
declare function uploadBatch(day: string, batch: object[], signal: AbortSignal): Promise<void>;
/** Throws an error named 'TimeoutError' when the partner does not confirm in time. */
declare function commitExport(day: string, signal: AbortSignal): Promise<void>;

export async function exportDay(day: string): Promise<ExportResult | undefined> {
  const idempotency = await DI.resolve(IdempotencyService);

  try {
    const outcome = await idempotency.run(
      { namespace: 'partner:daily-export' },
      day,
      async (signal) => {
        let rows = 0;
        for await (const batch of readOrderBatches(day)) {
          signal.throwIfAborted();
          await uploadBatch(day, batch, signal);
          rows += batch.length;
        }

        try {
          await commitExport(day, signal);
        } catch (err) {
          if (err instanceof Error && err.name === 'TimeoutError') {
            throw new IdempotencyOutcomeUnknown(`the partner did not confirm the export of ${day}`);
          }
          throw err;
        }
        return { day, rows };
      },
      {
        ttl: '7d',
        lease: '2m',
        toReply: (result) => ({ kind: 'export', body: result }),
        fromReply: (reply) => reply.body as ExportResult,
      },
    );
    return outcome.value;
  } catch (err) {
    if (err instanceof IdempotencyLeaseLost) {
      // another replica may hold the key now and finish the export
      return undefined;
    }
    throw err;
  }
}
```

## How it works

```mermaid
sequenceDiagram
    participant A as Replica A
    participant S as IdempotencyStore
    participant B as Replica B
    A->>S: claim key, lease 2m
    loop every third of the lease
        A->>S: renew
    end
    Note over A,S: renewals fail for a whole lease
    A->>A: signal aborts with IdempotencyLeaseLost
    B->>S: claim key after the lease ended
    S-->>B: claimed
    A->>S: store the reply
    S-->>A: refused, the token is not the holder's
```

- A claim is a lease fenced by a token. `run()` renews it every third of the lease while the function runs; a failed renewal is logged as a warning and retried.
- The lease is lost when a renewal finds the key taken by another caller, or when no renewal succeeded for a whole lease. Then `signal` aborts with `IdempotencyLeaseLost`.
- Every write of a claim checks its token, so a replica that lost its lease never stores its reply over the new holder's. If its function still returns, `run()` logs a warning and answers the value, and a repeat runs the function again.
- `IdempotencyOutcomeUnknown` keeps the claim instead of releasing it. Repeats get `IdempotencyInFlight` until the lease ends, then run again. Without it, a retry right after the timeout could upload a second time while the partner still processes the first.

Every rule: [Leases](../README.md#leases) and [Guarantees](../README.md#guarantees).

## Variations

- **A shorter lease takes a dead replica's work over sooner**; a longer one survives a longer database outage before the lease is lost. The renewal interval follows it (a third of the lease).
- **Claim in one place, settle in another.** `acquire(scope, key, { fingerprint, lease })` is the half of `run()` that claims. It answers `done` with the stored reply, `running` with `retryAfterMs`, or `claimed` with a handle that renews until you settle it: `complete(reply, ttlMs)` (answers `false` when the lease was lost), `release()`, or `abandon()`, which stops renewing and leaves the key to its lease.

```ts sample
import { DI } from '@spinajs/di';
import { IdempotencyService } from '@spinajs/idempotency';
import type { IdempotencyHandle, IdempotencyScope } from '@spinajs/idempotency';

const IMPORTS: IdempotencyScope = { namespace: 'imports:customers' };

export interface ImportSummary {
  file: string;
  rows: number;
}

/** Stage 1: claims the file by its checksum. Answers the handle the last stage settles. */
export async function startImport(checksum: string): Promise<IdempotencyHandle | ImportSummary | 'running'> {
  const idempotency = await DI.resolve(IdempotencyService);
  const acquired = await idempotency.acquire(IMPORTS, checksum, { lease: '1m' });
  if (acquired.state === 'done') {
    return acquired.reply.body as ImportSummary;
  }
  if (acquired.state === 'running') {
    return 'running';
  }
  return acquired.handle;
}

/** Last stage: stores the summary, or frees the file for another attempt when the import failed. */
export async function finishImport(handle: IdempotencyHandle, summary: ImportSummary | Error): Promise<boolean> {
  if (summary instanceof Error) {
    await handle.release();
    return false;
  }
  const idempotency = await DI.resolve(IdempotencyService);
  return handle.complete({ kind: 'import', body: summary }, idempotency.ttlOf('30d'));
}
```

- **Test it with a fake clock.** Register `FakeClock` from `@spinajs/durable/testing` as `Clock`, and its `dbSource` as `DbTimeSource`, both with `{ replace: true }`. Then `await clock.advance(ms)` ends a lease without waiting:

```ts sample
import 'mocha';
import { expect } from 'chai';
import { Clock, DbTimeSource } from '@spinajs/durable';
import { FakeClock } from '@spinajs/durable/testing';
import { IdempotencyInFlight, IdempotencyOutcomeUnknown, IdempotencyService } from '@spinajs/idempotency';
import type { StoredReply } from '@spinajs/idempotency';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

describe('daily export', () => {
  let app: TestApp;
  let clock: FakeClock;

  beforeEach(async () => {
    clock = new FakeClock('2026-01-01T00:00:00Z');
    app = await createTestApp({
      config: { idempotency: { store: 'MemoryIdempotencyStore', lease: '30s' } },
      register: (container) => {
        container.register(() => clock).as(Clock, { replace: true });
        container.register(() => clock.dbSource).as(DbTimeSource, { replace: true });
      },
    });
  });

  afterEach(() => app.dispose());

  it('runs again once the lease of an unconfirmed export ends', async () => {
    const idempotency = await app.resolve(IdempotencyService);
    const scope = { namespace: 'partner:daily-export' };
    const opts = {
      ttl: '7d',
      toReply: (rows: number) => ({ kind: 'rows', body: rows }),
      fromReply: (reply: StoredReply) => reply.body as number,
    };

    const unconfirmed = idempotency.run(scope, '2026-01-01', () => Promise.reject(new IdempotencyOutcomeUnknown('no answer')), opts);
    await unconfirmed.then(
      () => expect.fail('expected IdempotencyOutcomeUnknown'),
      (err: unknown) => expect(err).to.be.instanceOf(IdempotencyOutcomeUnknown),
    );

    const retry = idempotency.run(scope, '2026-01-01', async () => 120, opts);
    await retry.then(
      () => expect.fail('expected IdempotencyInFlight'),
      (err: unknown) => expect(err).to.be.instanceOf(IdempotencyInFlight),
    );

    await clock.advance(30_001);
    expect(await idempotency.run(scope, '2026-01-01', async () => 120, opts)).to.deep.equal({ replayed: false, value: 120 });
  });
});
```

## Pitfalls

- **A function that ignores `signal` keeps running after the lease is lost.** The new holder runs the same work at the same time. Check the signal between batches and pass it to `fetch` and other calls that accept one.
- **Do not catch `IdempotencyLeaseLost` inside the function and carry on.** Its reply would not be stored anyway.
- **Throw `IdempotencyOutcomeUnknown` only when the effect may have happened.** For an error that proves nothing happened (a refused connection, a validation error), let it through: the key is released and a retry runs at once.
- **A handle from `acquire()` must be settled.** Until `complete()`, `release()` or `abandon()`, it renews its lease, and repeats get `running`.

## See also

- [`@spinajs/idempotency`](../README.md)
- [Run an operation once per key](01-run-an-operation-once.md)
- [`@spinajs/durable`](../../durable/README.md): the clock and heartbeat behind the lease

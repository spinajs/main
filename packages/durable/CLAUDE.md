# @spinajs/durable

For editing this package. Behaviour and API: [docs/durable/README.md](../../docs/durable/README.md). `queue`,
`scheduler`, `workflow`, `idempotency`, `http-socket`, `tenancy-orm` and `simulation` build on it: a wrong lease lets
two replicas do the same work.

## Test

From `packages/durable`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

## Invariants

- **A claim is a compare-and-set on the epoch the caller read** (`RowLease.claimObserved`). Never increment and read
  back: two callers with one owner string would get the same epoch. `release()` keeps the epoch.
- **`Heartbeat` counts the lease from the start of the renewal**, not from its return (`lastOk = startedAt`). Otherwise
  it reports a lease as held after another owner could take it.
- **Time and timers go through `Clock`**, never `Date.now()` or a global timer: `FakeClock` and the simulation
  replace it.
- **Do not rename `DurableSystemClock` to `SystemClock`**: DI caches by class name and `authz` has a `SystemClock`.
- **Keep the name `NonRetryableError`**: `queue` recognises it by name when a second copy of this package is loaded.

## Where a change reaches further

- **A new abstract `Clock` member**: `FakeClock` and `SimClock` in `packages/simulation`. Prefer a method with a default
  body, as `sleep()`.
- **Clock, retry and heartbeat exports** are re-exported one by one in `packages/scheduler/src/index.ts`.
- **A new `FaultPointName`**: the point in its package and the list in `docs/durable/recipes/06-inject-faults.md`.

# @spinajs/threading

For editing this package. Behaviour and API: [docs/threading/README.md](../../docs/threading/README.md).

## Test

From `packages/threading`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs.

- `test/mutex.test.ts` is empty. The contract of `Mutex` is tested in
  `packages/orm-threading/test/integration/contract.ts`, against a real engine.

## Invariants

- **No backend here.** `Mutex` stays abstract; a backend is a package that registers `as(Mutex)`.
- **`criticalSection` works without a logger.** `@spinajs/log` may not be loaded, so `LOG` can resolve to `null`.
- **A failed callback does not stop its queue**: the caller gets the error, the next callback runs.
- **`processIdentity()` is at most 32 characters**, the width of `__mutex__.Holder`. `createProcessIdentity` cuts the
  host from the left, because the end of a pod name is what tells two pods apart.

## Where a change reaches further

- **A new abstract method on `Mutex`** breaks `OrmMutex` in `packages/orm-threading` and every backend in an
  application.
- `@spinajs/scheduler` uses the mutex and `processIdentity()` for its leases.

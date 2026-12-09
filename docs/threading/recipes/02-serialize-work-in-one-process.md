# Serialize work inside one process

Two requests that read, change and write the same record at once can overwrite each other: both read a balance of 100, both withdraw 60, both succeed. `criticalSection(name, callback)` queues callbacks under one name, so they run one after another in call order, and returns each callback's result. It needs no backend and no configuration.

## When to use

- A read-modify-write on one record must not interleave with another for the same record.
- Concurrent callers should share one expensive operation, such as an access token refresh.
- A cache warm-up, file rewrite or reindex must not start while the previous one runs.

## What you need

- Packages: `@spinajs/threading`
- Optional: `@spinajs/log`, to see `Entering critical section` / `Leaving critical section` lines at `trace` level for the `THREADING` logger.

## Steps

1. Choose a name per resource, with the key in it: `wallet:${walletId}`. Calls for different wallets then run in parallel.
2. Put the whole read-modify-write inside the callback.
3. Return the result from the callback, or throw. The promise `criticalSection()` returns settles with that result or error.

```ts sample
import { criticalSection } from '@spinajs/threading';

interface Wallet {
  id: number;
  balance: number;
}

const store = new Map<number, Wallet>([[1, { id: 1, balance: 100 }]]);

async function loadWallet(id: number): Promise<Wallet> {
  const wallet = store.get(id);
  if (!wallet) {
    throw new Error(`wallet ${id} not found`);
  }
  return { ...wallet };
}

async function saveWallet(wallet: Wallet): Promise<void> {
  store.set(wallet.id, wallet);
}

export function withdraw(walletId: number, amount: number): Promise<number> {
  return criticalSection(`wallet:${walletId}`, async () => {
    const wallet = await loadWallet(walletId);
    if (wallet.balance < amount) {
      throw new Error(`wallet ${walletId}: insufficient funds`);
    }

    wallet.balance -= amount;
    await saveWallet(wallet);
    return wallet.balance;
  });
}

async function main() {
  const results = await Promise.allSettled([withdraw(1, 60), withdraw(1, 60), withdraw(1, 30)]);
  console.log(results.map((r) => (r.status === 'fulfilled' ? r.value : (r.reason as Error).message)));
  // [ 40, 'wallet 1: insufficient funds', 10 ]
}

void main();
```

Without the section, the same three calls read the balance before any of them writes it, and the first two both end at `40`.

## How it works

1. `criticalSection()` keeps the tail of a promise chain per name in a module-level map.
2. A new call chains its callback behind that tail and becomes the new tail. The first call for a name starts at once.
3. When its turn comes, the callback runs. A failed callback rejects only its own caller's promise; the next callback in the queue still runs.
4. When the queue for a name is empty, the name is removed from the map.

See [Critical section and rate limit](../03-critical-section-and-rate-limit.md).

## Variations

- **Share one refresh between callers.** Check a cache inside the section: the first caller fetches, the queued ones find the fresh value. A full example is [Refresh an access token once for queued callers](../03-critical-section-and-rate-limit.md#refresh-an-access-token-once-for-queued-callers).
- **Serialize inside the process and across instances.** The database mutex has one default holder per process, so callers inside one process do not exclude each other. Wrap the mutex call in a section with the same name:

  ```ts sample
  import { criticalSection, mutex_acquire, mutex_release } from '@spinajs/threading';

  export function rebuildSearchIndex(rebuild: () => Promise<void>): Promise<boolean> {
    return criticalSection('search-index', async () => {
      const options = { Name: 'search-index', ttl: 10 * 60 * 1000 };
      if (!(await mutex_acquire(options)).Locked) {
        return false;
      }

      try {
        await rebuild();
        return true;
      } finally {
        await mutex_release(options);
      }
    });
  }
  ```

- **Space the calls.** `rateLimit(name, callback, ms)` is a critical section that waits `ms` before each callback; see [Throttle and retry calls to an external API](03-throttle-and-retry-calls.md).

## Pitfalls

- **Calling a section from inside a section with the same name never finishes.** The inner call waits for the outer one, and the outer one waits for the inner one. Use another name, or call the inner code directly.
- **Exclusion is per process.** Cluster workers, PM2 instances and other servers each have their own queue. Use a [named mutex](01-run-a-job-on-one-instance.md) for those.
- **A section only protects code that goes through it.** Every writer of the record must use the same name; a direct `saveWallet()` elsewhere is not queued.
- **The queue is not durable.** Queued callbacks are lost on a crash or restart.
- **Names are global to the process.** Two unrelated modules that both use `cache` queue behind each other. Prefix the name with the resource: `wallet:`, `oauth-token`.

## See also

- [Critical section and rate limit](../03-critical-section-and-rate-limit.md)
- [Run a job on one instance only](01-run-a-job-on-one-instance.md)
- [Throttle and retry calls to an external API](03-throttle-and-retry-calls.md)

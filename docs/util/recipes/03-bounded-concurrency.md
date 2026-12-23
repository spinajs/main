# Process many items without overloading a dependency

You have ten thousand records to push to an API that allows five requests at a time and takes a hundred records per request. Split the work into batches, run a fixed number of them at once, and put a shared limit in front of the API so other code paths that call it at the same time wait their turn instead of being rejected.

## When to use

- A sync, import or export job calls a rate-limited API or a database for many items.
- `Promise.all(items.map(...))` opens too many connections or runs out of memory.
- Several jobs or request handlers in one process call the same dependency and must share one limit.
- Updates for one key (an account, an order) must never overlap.

## What you need

- Packages: `@spinajs/util`

## Steps

1. Build a concurrency limiter once and put it first in a pipeline for the dependency. Keep a reference to the strategy to read its counters.
2. Split the input with `_batch(size)`.
3. Process the batches with `_concurrent(callback, n)`: at most `n` callbacks run at once, and the results keep the input order.
4. Run each call through the pipeline, so the shared limit and the retries apply to every caller.

```ts sample
import { ResiliencePipelineBuilder, _batch, _chain, _concurrent, concurrencyLimiterStrategy, sleep } from '@spinajs/util';

type Contact = { id: number; email: string };

// Stands in for the real API client.
async function upsertContacts(batch: Contact[], signal: AbortSignal): Promise<number> {
  await sleep(20);
  signal.throwIfAborted();
  return batch.length;
}

const crmLimiter = concurrencyLimiterStrategy<number>({ PermitLimit: 5, QueueLimit: Infinity });

const crm = new ResiliencePipelineBuilder<number>()
  .addStrategy(crmLimiter)
  .addRetry({ MaxRetryAttempts: 2, Delay: 250 })
  .addTimeout(10_000)
  .build();

export async function syncContacts(contacts: Contact[]): Promise<number> {
  const counts = await _chain<number[]>(
    contacts,
    _batch(100),
    _concurrent((batch: Contact[]) => crm.execute((ctx) => upsertContacts(batch, ctx.Signal)), 5),
  );
  return counts.reduce((sum, n) => sum + n, 0);
}

const contacts = Array.from({ length: 2_000 }, (_, i) => ({ id: i, email: `user${i}@example.com` }));

// Two jobs at once: each runs up to 5 batches, the limiter keeps the API at 5 in total.
Promise.all([syncContacts(contacts), syncContacts(contacts)]).then(([a, b]) => {
  console.log(a, b, crmLimiter.stats.peak, crmLimiter.stats.runs);
  // 2000 2000 5 40
}, console.error);
```

## How it works

- `_batch(100)` splits the array into arrays of at most 100 elements, synchronously.
- `_concurrent(cb, 5)` starts at most five workers; each takes the next element when its previous call settles. The first rejection rejects the whole call; the other workers still keep taking elements until the input runs out.
- `_chain(value, ...steps)` starts from `value` and passes each step's result to the next, awaiting promises.
- The concurrency limiter strategy holds a permit pool shared by every `execute` of that pipeline. A call that finds no free permit waits in a first-in first-out queue (`QueueLimit: Infinity`), or is rejected with `RateLimiterRejectedException` when the queue is full. A queued call whose `Signal` aborts leaves the queue.
- Because the limiter is the outermost strategy, a call holds its permit through its retries and their delays.
- `crmLimiter.stats` reads live values: `active`, `queued`, `peak` and `runs`.

See [Async combinators](../04-async-combinators.md) for every combinator and [Concurrency limiter](../07-resilience-pipeline.md#concurrency-limiter) for the limiter options.

## Variations

- **One at a time, in order.** `_sequence(cb)` maps one element after another, for writes that must not overlap: `_chain(rows, _batch(500), _sequence((b) => repo.insert(b)))`.
- **Shed load instead of queueing.** `addConcurrencyLimiter({ PermitLimit: 20, QueueLimit: 0 })` rejects at once with `RateLimiterRejectedException`; map it to HTTP 503 in a request handler.
- **Serialise per key.** `KeyedMutex` runs tasks for one key one after another, in call order, while different keys run in parallel. A failed task does not block the next, and idle keys are forgotten.

  ```ts sample
  import { KeyedMutex, sleep } from '@spinajs/util';

  const balances = new Map<string, number>([['acc-1', 100]]);
  const accounts = new KeyedMutex<string>();

  async function withdraw(account: string, amount: number): Promise<number> {
    return accounts.runExclusive(account, async () => {
      const balance = balances.get(account) ?? 0;
      await sleep(10); // a read-modify-write that would race without the mutex
      if (balance < amount) throw new Error(`insufficient funds on ${account}`);
      balances.set(account, balance - amount);
      return balance - amount;
    });
  }

  Promise.allSettled([withdraw('acc-1', 60), withdraw('acc-1', 60)]).then((r) => console.log(r.map((x) => x.status), balances.get('acc-1')));
  // [ 'fulfilled', 'rejected' ] 40
  ```

- **Keep the event loop responsive in CPU-bound loops.** `await nextTick()` every few thousand iterations lets timers and I/O run; see [Process helpers](../06-process-helpers.md#waiting).

## Pitfalls

- **`_map` runs everything at once.** It is `Promise.all` over the whole array. Use `_concurrent` for input whose size you do not control.
- **`_concurrent` alone limits only its own call.** Two jobs with `_concurrent(cb, 5)` make ten calls at once. Share a limiter, as above, when the limit belongs to the dependency.
- **`QueueLimit` defaults to `0`.** Without it every call above `PermitLimit` is rejected, not queued.
- **A limiter built per call** has its own permits every time and limits nothing. Build the pipeline once.
- **`_concurrent` and `_batch` throw at creation** when `n` or `size` is not a positive integer. An input that is not an array fails when the step runs.

## See also

- [Async combinators](../04-async-combinators.md)
- [Resilience pipeline](../07-resilience-pipeline.md)
- [Async helpers, caches and graphs](../14-async-helpers-caches-and-graphs.md)
- [Call an unreliable service](02-call-an-unreliable-service.md)

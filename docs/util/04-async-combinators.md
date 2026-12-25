# Limited concurrency

`_concurrent` maps an array with an async callback and keeps at most `n` calls running at the same time. It sits between a `for` loop, which runs one call at a time, and `Promise.all`, which starts all of them.

For retries, timeouts and circuit breaking use the [resilience pipeline](07-resilience-pipeline.md).

## How it works

`_concurrent(callback, n)` returns a function that takes the array and resolves with the results.

1. It starts `n` workers, or one per element when the array is shorter.
2. Each worker takes the next element when its previous call settles.
3. The results keep the order of the input, whichever call finishes first.

```ts sample
import { BackoffType, ResiliencePipelineBuilder, _concurrent } from '@spinajs/util';

const retryTwice = new ResiliencePipelineBuilder<string>().addRetry({ MaxRetryAttempts: 2, Delay: 100, BackoffType: BackoffType.Linear }).build();

const fetchTitle = (url: string) =>
  retryTwice.execute(async (ctx) => {
    const res = await fetch(url, { signal: ctx.Signal });
    return (await res.text()).slice(0, 80);
  });

async function fetchTitles(urls: string[]): Promise<string[]> {
  const titles = await _concurrent(fetchTitle, 4)(urls);
  console.log(`fetched ${titles.length} pages`);
  return titles;
}

fetchTitles(['https://example.com']).then(console.log, console.error);
```

## Other flows

Write them as an `async` function:

| Flow | Code |
| --- | --- |
| One step after another | `await` each call |
| One element at a time | `for (const item of items) await save(item)` |
| Everything at once | `Promise.all(items.map(load))` |
| The first to settle | `Promise.race([loadA(id), loadB(id)])` |
| In batches | [`chunk(items, size)`](12-collections-objects-and-json.md), then a `for` loop or `_concurrent` over the batches |
| Branches and errors | `if`, `??`, `try` / `catch` / `finally` |

Exported types: `Constructor<T>` and `MaybePromise<T>` (`T | Promise<T>`).

## Important behaviour

- `_concurrent` throws at creation when `n` is not a positive integer, and throws synchronously when the input is not an array.
- It rejects on the first failure, but the other workers keep taking elements until the input runs out.
- The limit covers one call. Two calls with `n = 5` run ten callbacks; share a [concurrency limiter](07-resilience-pipeline.md#concurrency-limiter) when the limit belongs to the dependency.

## Patterns and antipatterns

```ts
// Don't: every request starts at once
await Promise.all(ids.map((id) => api.load(id)));

// Do: four at a time, when you do not control how long the list is
await _concurrent((id: number) => api.load(id), 4)(ids);
```

## Related

- [Process many items without overloading a dependency](recipes/03-bounded-concurrency.md)
- [Resilience pipeline](07-resilience-pipeline.md): retry, timeout, circuit breaker and fallback for one operation.
- [Process helpers](06-process-helpers.md): `sleep`, `withTimeout`, `nextTick`.

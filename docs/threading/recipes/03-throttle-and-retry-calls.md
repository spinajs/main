# Throttle and retry calls to an external API

A partner API accepts a few requests per second and answers `429` or `5xx` when you go faster or it is busy. Send every request through `rateLimit()`, so calls from anywhere in the process go out one at a time with a pause between them, and retry failed ones with `delay()`.

## When to use

- An ERP, payment or mail API limits how often you may call it.
- Several services, jobs or requests in one process call the same API.
- A failed call should be retried after a growing pause, or after the time the API asks for.
- A status should be polled until it changes.

## What you need

- Packages: `@spinajs/threading`

## Steps

1. Wrap each request in `rateLimit(name, callback, ms)`. Use one name per API, so all callers share one queue.
2. Retry with `delay(ms, callback)`: it waits, runs the callback and resolves with its result, so the wait and the retried call are one promise.
3. Keep retries in the same queue: the retried call goes through `rateLimit()` again.

```ts sample
import { delay, rateLimit } from '@spinajs/threading';

export interface ApiResponse {
  status: number;
  retryAfterMs?: number;
}

export type Send = (path: string, body: unknown) => Promise<ApiResponse>;

export class ErpClient {
  protected send: Send;
  protected spacingMs: number;

  constructor(send: Send, spacingMs = 250) {
    this.send = send;
    this.spacingMs = spacingMs;
  }

  public async post(path: string, body: unknown): Promise<ApiResponse> {
    // rateLimit() types an async callback's result as a nested promise; await flattens it.
    return await rateLimit('erp-api', () => this.send(path, body), this.spacingMs);
  }

  public async postWithRetry(path: string, body: unknown, attempts = 4): Promise<ApiResponse> {
    let response = await this.post(path, body);

    for (let attempt = 1; attempt < attempts && this.isRetryable(response); attempt++) {
      const pause = response.retryAfterMs ?? 500 * 2 ** attempt;
      response = await delay(pause, () => this.post(path, body));
    }

    return response;
  }

  protected isRetryable(response: ApiResponse): boolean {
    return response.status === 429 || response.status >= 500;
  }
}

export async function pushOrders(client: ErpClient, orders: { id: number }[]): Promise<number[]> {
  const responses = await Promise.all(orders.map((order) => client.postWithRetry('/orders', order)));
  return orders.filter((_, i) => responses[i].status >= 400).map((order) => order.id);
}
```

`pushOrders()` starts every order at once, but `rateLimit()` sends them one by one, 250 ms apart. It returns the ids that still failed after the retries.

## How it works

1. `rateLimit(name, callback, ms)` is `criticalSection(name, () => delay(ms, callback))`.
2. Calls under one name queue in call order. Each one, when its turn comes, waits `ms`, then runs the callback.
3. The next call starts its wait only after the previous callback settled. The gap is `ms` after the previous call finished, not after it started.
4. `delay(duration, callback)` runs the callback on a `setTimeout`. A returned promise is followed; a throw rejects.

See [Critical section and rate limit](../03-critical-section-and-rate-limit.md) and [Delay and sleep](../04-delay-and-sleep.md).

## Variations

- **Poll until a state changes.** `sleep(ms)` waits and resolves with nothing:

  ```ts sample
  import { sleep } from '@spinajs/threading';

  export async function waitForShipment(readStatus: () => Promise<'pending' | 'shipped'>, timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs;
    let status = await readStatus();

    while (status === 'pending' && Date.now() < deadline) {
      await sleep(2_000);
      status = await readStatus();
    }

    return status;
  }
  ```

- **One limit per account.** Put the key in the name, `erp-api:${tenantId}`, when the API limits each account separately.
- **Run something later and keep its result.** `await delay(30_000, () => sendReminder(userId))` resolves with what `sendReminder` returned.

## Pitfalls

- **The first call waits too.** `rateLimit()` waits `ms` before every callback, also when the queue is empty. Use it for spacing, not for latency-sensitive single calls.
- **Throughput is lower than `1000 / ms` per second.** The pause starts after each call finished, so a call that takes 200 ms with `ms = 250` gives about two calls per second.
- **The limit is per process.** Three instances with `ms = 250` send three times as many requests. Divide the budget, or route the calls through one worker.
- **Retrying inside the callback blocks the queue.** A `delay()` inside the `rateLimit()` callback holds every other caller for the whole pause. Retry outside it, as `postWithRetry()` does.
- **`delay()` cannot be cancelled.** Check a flag inside the callback when the work may become unnecessary.
- **`sleep()` here takes milliseconds only.** `sleep()` from `@spinajs/util` also takes a `TimeSpan` or a duration string.

## See also

- [Critical section and rate limit](../03-critical-section-and-rate-limit.md)
- [Delay and sleep](../04-delay-and-sleep.md)
- [Serialize work inside one process](02-serialize-work-in-one-process.md)

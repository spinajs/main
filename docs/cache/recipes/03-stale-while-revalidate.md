# Serve stale values while one refresh runs

A dashboard query takes two seconds. With a plain `ttl`, the first request after each expiry waits for it. Add `swr` (stale-while-revalidate): after `ttl`, `wrap` returns the old value at once and runs one refresh in the background, so no request waits while the value is warm.

## When to use

- A value is slow to compute and a few seconds or minutes of age are acceptable.
- Traffic is steady, so the value is read again soon after it expires.
- An upstream sometimes fails, and the old value is better than an error for a while.

## What you need

- Packages: `@spinajs/cache`
- `ttl + swr` within `cache.maxTtl` (default `'1h'`).

## Steps

1. Set `ttl` to how long the value counts as fresh, and `swr` to how long after that it may still be served while a refresh runs.
2. Tag the value as usual. An invalidated value is never served, also inside its `swr` window.

```ts sample
import { anyTag, cache } from '@spinajs/cache';

interface DashboardStats {
  openOrders: number;
  revenueToday: number;
  computedAt: Date;
}

async function computeStats(): Promise<DashboardStats> {
  return { openOrders: 42, revenueToday: 12_480, computedAt: new Date() };
}

export function dashboardStats(): Promise<DashboardStats> {
  return cache().wrap('dashboard:stats', { ttl: '30s', swr: '10m', tags: [anyTag('order')] }, computeStats);
}
```

## How it works

| Age of the entry | `wrap` | `get` | `lookup` |
| --- | --- | --- | --- |
| Below `ttl` | The value | The value | A hit, `stale: false` |
| From `ttl` to `ttl + swr` | The stale value at once, and one background refresh | `undefined` | A hit, `stale: true`, with `fill` |
| Past `ttl + swr`, or a tag invalidated | Computes, the caller waits | `undefined` | A miss, with `fill` |

- One refresh runs per key at a time. It reads the tag versions before it computes and stores under them, so an invalidation during the refresh leaves its result invalid.
- A failed refresh is logged on the logger `cache` with `op: 'refresh'`. The stale value stays until its window ends; the next stale read starts another refresh.
- A caller that misses after an invalidation does not wait for a refresh that began before it.

See [Reading and writing](../README.md#reading-and-writing) for the full rules.

## Variations

- **Stale reads in two calls.** `lookup` returns a stale hit with `stale: true` and a `fill`. The stale entry stays until a fill replaces it, so you choose when and whether to refresh:

```ts sample
import { cache } from '@spinajs/cache';

async function fetchRates(): Promise<Record<string, number>> {
  return { EUR: 1, USD: 1.08, PLN: 4.27 };
}

export async function exchangeRates(): Promise<Record<string, number>> {
  const found = await cache().lookup<Record<string, number>>('exchange-rates', { ttl: '15m', swr: '45m', tags: ['exchange-rates'] });
  if (found.hit && !found.stale) {
    return found.value;
  }
  try {
    const rates = await fetchRates();
    await found.fill?.(rates);
    return rates;
  } catch (error) {
    // The provider is down: a rate up to an hour old beats no answer.
    if (found.hit) {
      return found.value;
    }
    throw error;
  }
}
```

- **Longer windows.** Raise `cache.maxTtl` when `ttl + swr` must exceed one hour.

```json
{ "cache": { "maxTtl": "6h" } }
```

## Pitfalls

- **`swr` is cut to fit `cache.maxTtl`.** With the default `'1h'`, `{ ttl: '30m', swr: '2h' }` serves stale values for about 30 minutes, not two hours, and no error says so.
- **A rarely read value refreshes late.** The refresh starts on the first read after `ttl`; that read gets the stale value. If the next read comes after `ttl + swr`, it waits for a full computation.
- **`get` never returns a stale value.** Use `wrap` or `lookup` to see stale hits.
- **The `ttl` is shortened by jitter.** Up to `cache.ttlJitter` (default 10%) of it, so a `'30s'` value may count as stale after 27 seconds.

## See also

- [Reading and writing](../README.md#reading-and-writing)
- [Cache an expensive computation](01-cache-a-computation.md)
- [Invalidate cached values when data changes](02-invalidate-on-change.md)
- [`@spinajs/cache-http`](../../cache-http/README.md#stale-while-revalidate): the same window for whole HTTP replies

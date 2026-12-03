# Invalidate cached values in every process

With several replicas or worker threads, each one holds its own memory cache. An invalidation in one of them must reach the others, or they keep serving the old value until its `ttl` ends. Give the cache a `TagBus` that carries tag bumps between them.

## When to use

- The app runs as several processes, containers or worker threads, each with its own `MemoryCacheStore`.
- A write in one replica must drop cached values in all of them.
- Several processes share one cache store behind a local memory tier (`TieredCacheStore`).

## What you need

- Packages: `@spinajs/cache`, `@spinajs/di`
- A transport every process can reach: a message broker, Redis pub/sub, or, for worker threads of one process, `BroadcastChannel` of `node:worker_threads`.

## Steps

1. Extend `TagBus` and implement `publish(bumps)` and `subscribe(fn)` over the transport. `subscribe` returns a function that ends the subscription.
2. Register it under `TagBus` as a singleton, and call `preferTagBus('<ClassName>', rank)` with a rank above 0 at module load. The cache then picks it over `InProcessTagBus`, whose rank is 0.
3. Import the module in every process before its first cache call.

The sample below reaches every worker thread of one process. For processes or hosts, put your broker client in the same two methods.

```ts sample
import { BroadcastChannel } from 'node:worker_threads';
import { preferTagBus, TagBus } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { Injectable, Singleton } from '@spinajs/di';

@Singleton()
@Injectable(TagBus)
export class WorkerTagBus extends TagBus {
  private readonly channel = new BroadcastChannel('cache-tag-bumps');

  constructor() {
    super();
    // An open channel would otherwise keep the thread alive after its work is done.
    this.channel.unref();
  }

  public async publish(bumps: readonly TagBump[]): Promise<void> {
    this.channel.postMessage(bumps);
  }

  public subscribe(fn: (bumps: readonly TagBump[]) => void): () => void {
    const listener = (event: Event) => fn((event as MessageEvent<TagBump[]>).data);
    this.channel.addEventListener('message', listener);
    return () => this.channel.removeEventListener('message', listener);
  }
}

preferTagBus(WorkerTagBus.name, 10);
```

## How it works

```mermaid
sequenceDiagram
  participant A as Process A
  participant Bus as TagBus
  participant B as Process B
  A->>A: invalidate(any:invoice) bumps its own stores
  A->>Bus: publish the bumps
  Bus->>B: deliver the bumps
  B->>B: bump the tags in every configured cache
```

- `invalidate(tags)` bumps the tags in every configured cache of the process at once, then publishes the bumps. Every delivered bump is applied the same way, also an echo of the process's own bumps, which costs a miss and nothing else.
- A bump carries a tag and a stamp, never a key or a value. A bus must deliver each bump with the stamp it was published with, and may repeat or reorder bumps.
- A failed publish is logged; the local bumps stand. Disposing the container ends the subscription.
- The bus is picked when the `CacheService` resolves, on the first cache call: `cache.bus` when set, else the registered bus with the highest `preferTagBus` rank.

See [The tag bus](../01-bus-and-tiers.md#the-tag-bus) for the full rules.

## Variations

- **Name the bus in configuration.** `cache.bus` takes the class name of any registered `TagBus` and wins over the ranks, for example `InProcessTagBus` in tests. A name nobody registered fails the first cache call with `InvalidOption`.

```json
{ "cache": { "bus": "WorkerTagBus" } }
```

- **A shared store behind a local tier.** `TieredCacheStore` puts a `MemoryCacheStore` (`upper`) in front of a shared store (`lower`), so a value computed in one process is found by the others. `lower` names a `CacheStore` registered under its class name; `@spinajs/cache` itself ships only `MemoryCacheStore`, so the shared store comes from another package or your own `CacheStore`. `consistency: 'strict'` reads the lower tier every time.

```json
{ "cache": { "caches": { "shared": { "store": "TieredCacheStore", "lower": "MySharedStore", "consistency": "eventual" } } } }
```

- **A breaker for the lower tier.** After `cache.breaker.failures` failures in a row (default 5) the lower tier is not called for `cache.breaker.resetAfter` (default `'10s'`); meanwhile, what only the lower tier holds is a miss. See [Tiered store](../01-bus-and-tiers.md#tiered-store).

## Pitfalls

- **A process that does not import the bus** falls back to `InProcessTagBus` without an error: it neither sends nor hears bumps. Import the bus module from the app's entry file.
- **`preferTagBus` after the first cache call** changes nothing in that process: the bus is already picked.
- **A lost message is not sent again.** The other processes keep the old value until its `ttl` ends. Keep `ttl` short for values that must be fresh everywhere.
- **Do not re-stamp bumps.** Pass the `TagBump` objects through as they are; a bus that builds new versions breaks the echo detection that buses of other packages rely on.
- **Tags are not scoped by tenant.** A bump of `any:invoice` from one tenant bumps the tag for all of them.

## See also

- [Tag bus and tiered stores](../01-bus-and-tiers.md)
- [Invalidate cached values when data changes](02-invalidate-on-change.md)
- [Cache per tenant](04-cache-per-tenant.md)

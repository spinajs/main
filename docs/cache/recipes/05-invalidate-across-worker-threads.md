# Invalidate cached values across worker threads

Worker threads of one process each boot their own app and hold their own memory cache. An invalidation in one thread must reach the others, or they keep serving the old value until its `ttl` ends. Give the cache a `TagBus` over `BroadcastChannel` of `node:worker_threads`.

This recipe covers worker threads of **one** process only. For several processes or hosts, [`@spinajs/cache-redis`](../../cache-redis/README.md) provides a shared store (`RedisCacheStore`) and a bus over Redis pub/sub (`RedisTagBus`). For another transport (a message broker), implement the same `TagBus` extension point, as in [Variations](#variations).

## When to use

- The app runs worker threads, each with its own `MemoryCacheStore`.
- A write in one thread must drop cached values in all of them.
- You need a template for your own bus over a shared transport.

## What you need

- Packages: `@spinajs/cache`, `@spinajs/di`

## Steps

1. Extend `TagBus` and implement `publish(bumps)` and `subscribe(fn)` over the transport. `subscribe` returns a function that ends the subscription.
2. Register it under `TagBus` as a singleton, and call `preferTagBus('<ClassName>', rank)` with a rank above 0 at module load. The cache then picks it over `InProcessTagBus`, whose rank is 0.
3. Import the module in every thread before its first cache call.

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
  participant A as Worker thread A
  participant Bus as BroadcastChannel
  participant B as Worker thread B
  A->>A: invalidate(any:invoice) bumps its own stores
  A->>Bus: publish the bumps
  Bus->>B: deliver the bumps
  B->>B: bump the tags in every configured cache
```

- `invalidate(tags)` bumps the tags in every configured cache of the thread's app at once, then publishes the bumps. Every delivered bump is applied the same way, also an echo of the app's own bumps, which costs a miss and nothing else.
- A bump carries a tag and a stamp, never a key or a value. A bus must deliver each bump with the stamp it was published with, and may repeat or reorder bumps.
- A failed publish is logged; the local bumps stand. Disposing the container ends the subscription.
- The bus is picked when the `CacheService` resolves, on the first cache call: `cache.bus` when set, else the registered bus with the highest `preferTagBus` rank.

See [The tag bus](../01-bus-and-tiers.md#the-tag-bus) for the full rules.

## Variations

- **Several processes or hosts.** `BroadcastChannel` does not leave the process. Over Redis, import `@spinajs/cache-redis` and set `cache.bus` to `RedisTagBus` (see [Tag bus over Redis pub/sub](../../cache-redis/01-tag-bus.md)). For another transport, implement the same two methods over it. The cache needs only `publish` and `subscribe`; the transport client is yours. In the sample, `AppPubSub` stands for that client, registered by your app:

```ts sample
import { preferTagBus, TagBus } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { Autoinject, Injectable, Singleton } from '@spinajs/di';

export abstract class AppPubSub {
  public abstract publish(channel: string, message: string): Promise<void>;
  public abstract subscribe(channel: string, handler: (message: string) => void): () => void;
}

@Singleton()
@Injectable(TagBus)
export class SharedTagBus extends TagBus {
  @Autoinject()
  protected PubSub: AppPubSub;

  public async publish(bumps: readonly TagBump[]): Promise<void> {
    await this.PubSub.publish('cache-tag-bumps', JSON.stringify(bumps));
  }

  public subscribe(fn: (bumps: readonly TagBump[]) => void): () => void {
    return this.PubSub.subscribe('cache-tag-bumps', (message) => fn(JSON.parse(message) as TagBump[]));
  }
}

preferTagBus(SharedTagBus.name, 20);
```

- **Name the bus in configuration.** `cache.bus` takes the class name of any registered `TagBus` and wins over the ranks, for example `InProcessTagBus` in tests. A name nobody registered fails the first cache call with `InvalidOption`.

```json
{ "cache": { "bus": "WorkerTagBus" } }
```

- **A shared store behind a local tier.** `TieredCacheStore` puts a `MemoryCacheStore` (`upper`) in front of a shared store (`lower`). `lower` names a `CacheStore` registered under its class name: `RedisCacheStore` of [`@spinajs/cache-redis`](../../cache-redis/README.md), or your own `CacheStore` (`@NewInstance()`, `@Injectable(CacheStore)`). A store never hands out a version twice, a version is never empty and holds no `|`, and an entry that holds a version the store lost is invalid; see [Tags and versions](../README.md#tags-and-versions).

## Pitfalls

- **This bus does not reach other processes.** Replicas behind a load balancer, cluster workers and other hosts keep their old values until their `ttl` ends. They need a bus over a shared transport: `RedisTagBus` of `@spinajs/cache-redis`, or your own as in the variation above.
- **A thread that does not import the bus** falls back to `InProcessTagBus` without an error: it neither sends nor hears bumps. Import the bus module from the entry file of every worker.
- **`preferTagBus` after the first cache call** changes nothing in that app: the bus is already picked.
- **A lost message is not sent again.** The other threads keep the old value until its `ttl` ends. Keep `ttl` short for values that must be fresh everywhere.
- **Do not re-stamp bumps.** Pass the `TagBump` objects through as they are; a bus that builds new versions breaks the echo detection that buses of other packages rely on.
- **Tags are not scoped by tenant.** A bump of `any:invoice` from one tenant bumps the tag for all of them.

## See also

- [Tag bus and tiered stores](../01-bus-and-tiers.md)
- [Invalidate cached values when data changes](02-invalidate-on-change.md)
- [Cache per tenant](04-cache-per-tenant.md)
- [`@spinajs/cache-redis`](../../cache-redis/README.md): shared store and tag bus over Redis

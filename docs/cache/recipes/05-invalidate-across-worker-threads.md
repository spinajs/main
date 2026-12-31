# Invalidate cached values across worker threads

Worker threads of one process each boot their own app and hold their own memory cache. An invalidation in one thread must reach the others, or they keep serving the old value until its `ttl` ends. Send the messages of the [message bus](../../message-bus/README.md) over `BroadcastChannel` of `node:worker_threads`.

This recipe covers worker threads of **one** process only. For several processes or hosts, [`RedisMessageTransport`](../../cache-redis/02-message-transport.md) of `@spinajs/cache-redis` or [`DbMessageTransport`](../../cache-orm/03-tag-log.md#messages-of-the-message-bus) of `@spinajs/cache-orm` carries the messages without code of yours. For another transport, such as a message broker, extend the same class.

## When to use

- The app runs worker threads, each with its own `MemoryCacheStore`.
- A write in one thread must drop cached values in all of them.
- You need a template for a transport of your own.

## What you need

- Packages: `@spinajs/cache`, `@spinajs/di`, `@spinajs/message-bus`

## Steps

1. Extend `MessageTransport` and implement `send(message)` and `listen(receive)`. `listen` resolves with a function that stops listening. The [transport for worker threads](../../message-bus/02-transports.md#a-transport-for-worker-threads) is ready to copy: `WorkerTransport` in `src/worker-transport.ts`.
2. Import the file in the entry file of every thread. It is the only transport that leaves the thread's application, so the bus takes it without a setting.
3. Invalidate as before. Nothing in the code that uses the cache changes:

```ts sample
import { cache } from '@spinajs/cache';

export async function pricesChanged(): Promise<void> {
  await cache().invalidate(['any:price']);
}
```

## How it works


```mermaid
sequenceDiagram
  participant A as Worker thread A
  participant T as BroadcastChannel
  participant B as Worker thread B
  A->>A: invalidate(any:price) drops the tag in its own caches
  A->>T: send the tags
  T->>B: deliver the tags
  B->>B: drop the tags in every configured cache
```

- Each thread has a bus of its own. The channel never gives a thread its own message back.
- A message carries tags, never a key or a value.
- When the message cannot be sent, `invalidate()` still resolves: a warning is logged and this thread has dropped the tags.

See [The message bus](../01-bus-and-tiers.md#the-message-bus) for the full rules.

## Variations

- **Name the transport in configuration.** With a second transport package installed, the bus needs the name, and the application does not start without it. In tests, name `InProcessTransport`:

```json
{ "messageBus": { "transport": "WorkerTransport" } }
```

- **A shared store behind a local tier.** `TieredCacheStore` puts a `MemoryCacheStore` (`upper`) in front of a shared store (`lower`). `lower` names a `CacheStore` registered under its class name: `RedisCacheStore` of [`@spinajs/cache-redis`](../../cache-redis/README.md), or your own `CacheStore` (`@NewInstance()`, `@Injectable(CacheStore)`). A store never hands out a version twice, a version is never empty and holds no `|`, and an entry that holds a version the store lost is invalid; see [Tags and versions](../README.md#tags-and-versions).

## Pitfalls

- **`BroadcastChannel` does not leave the process.** Replicas behind a load balancer, cluster workers and other hosts keep their old values until their `ttl` ends. They need a transport between processes.
- **A thread that does not import the transport** neither sends nor hears messages, and no error says so.
- **A lost message is not sent again.** The other threads keep the old value until its `ttl` ends. Keep `ttl` short for values that must be fresh everywhere.
- **Tags are not scoped by tenant.** A bump of `any:invoice` from one tenant bumps the tag for all of them.

## See also

- [Message bus and tiered stores](../01-bus-and-tiers.md)
- [Transports](../../message-bus/02-transports.md): what a transport has to do
- [Invalidate cached values when data changes](02-invalidate-on-change.md)
- [Cache per tenant](04-cache-per-tenant.md)
- [`@spinajs/cache-redis`](../../cache-redis/README.md): a shared store over Redis

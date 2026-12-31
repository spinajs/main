---
"@spinajs/cache": minor
"@spinajs/cache-orm": minor
---

`cache().invalidate(tags)` tells the other processes over `@spinajs/message-bus`, no longer over the `TagBus` that `cache.bus` names.

- With `@spinajs/cache-orm` the messages go through the table `cache_tag_log`, with `@spinajs/cache-redis` over the Redis channel `<keyPrefix>messages`. Each package registers its transport when you import it.
- With both packages, set `messageBus.transport`: the application does not start without it. With models that are `@Cacheable`, take `DbMessageTransport`: a message is saved with the transaction that sent it, and the other processes hear it within `cache.orm.tagLog.pollMs`. Without them, take `RedisMessageTransport`: they hear it in milliseconds, but a message sent while a process is disconnected does not reach it.
- With Redis ACLs, the user of `cache.redis` needs the new channel, for example `&cache:messages`. Every process that uses the cache opens a second connection to Redis to listen.
- To skip the inserts in an application with one process, set `messageBus.transport` to `InProcessTransport` beside `cache.bus: 'InProcessTagBus'`.
- `RedisTagBus` and a `TagBus` of your own no longer get the tags of `invalidate()`, nor those of the writes of `@spinajs/cache-orm`. Name `RedisMessageTransport`, or write a `MessageTransport` instead of your own bus.

An invalidation made during the shutdown, after the caches were disposed, still drops its tags in a shared store whose connection is open.

A process now drops the tags once per invalidation. Before, it also applied the echo of its own bumps, and lost what it had cached in between.

A publish that fails is counted as `messageBus.publishFailed`. `invalidate()` no longer counts `cache.error` with `op: 'publish'`; change the alerts that use it.

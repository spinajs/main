---
"@spinajs/cache-redis": minor
---

`RedisMessageTransport` carries the messages of `@spinajs/message-bus` over Redis pub/sub, on the channel `<keyPrefix>messages`. The bus uses it once the package is imported. With `@spinajs/cache-orm` beside it, set `messageBus.transport` to `RedisMessageTransport` or `DbMessageTransport`.

After a break in the connection it reports one gap, once it hears the other processes again. A message it cannot read is dropped, logged once without its text and counted by the metric `messageBus.unreadable`. `RedisTagBus` stays as it is and works beside it.

With Redis ACLs, the user of `cache.redis` needs the new channel, for example `&cache:messages`.

The functions `encodeBumps` and `decodeBumps` are no longer exported. They were internal to `RedisTagBus`.

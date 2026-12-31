# Messages of the message bus

`RedisMessageTransport` carries the messages of [`@spinajs/message-bus`](../message-bus/README.md) over Redis pub/sub. The other processes hear a message within milliseconds. It uses the connection settings in `cache.redis`. No cache has to keep its values in Redis.

The bus uses it once this package is imported.

With a second transport package installed, such as `@spinajs/cache-orm`, name the one to use. Without the name the application does not start:

```json
{ "messageBus": { "transport": "RedisMessageTransport" } }
```

## How it works

1. `MessageBus.publish(tags)` sends the message with `PUBLISH` to the channel `<keyPrefix>messages`, on the connection of the cache stores (`RedisCacheConnection`).
2. Every process with a subscriber on the bus listens on a second Redis connection, which only does that. It has the same options and closes with the first.
3. After a break the connection opens again, and the transport subscribes again. Once Redis confirmed that, it reports one gap, and the listeners of the bus start fresh.

## Important behaviour

- **A message that nobody hears is gone.** Redis pub/sub keeps nothing. A process that was cut off gets a gap instead.
- **`publish()` rejects when Redis does not take the message** within `commandTimeout`. The other processes may then miss the message, and get no gap for it. The change itself is saved by then: catch the error, unless the caller must know.
- **A database transaction does not hold a message back.** It is sent at once, also when the transaction rolls back later. Publish after the commit.
- **While Redis is not reachable, the transport waits** and connects again by itself. Each connection logs an outage once, so a process that listens logs two warnings: `cache-redis: the connection failed; cache calls read misses until it is back`, and `cache-redis: the connection that listens for messages failed; this process hears no other process until it is back`.
- **A connection that dies without a word,** for example in a firewall, is found by the TCP keep-alive. It starts after 30 seconds of silence; set `cache.redis.keepAlive` (milliseconds) to change that.
- **When Redis refuses `SUBSCRIBE`, the transport logs it once** and asks again every 5 seconds. With ACLs the Redis user needs the channel, for example `&cache:messages`.
- **A message it cannot read is dropped,** for example a text that another program sent to the channel. There is no gap for it. The log has one warning without the text.
- **All databases of one Redis server share the channels.** Give each application and environment its own `keyPrefix`; another `db` does not separate them.

## What a lost message leaves behind

| Cache | After a message was lost |
| --- | --- |
| store `RedisCacheStore` | nothing: every process reads the tag versions in Redis |
| `TieredCacheStore` with `consistency: "strict"` | nothing: every read is a read of Redis |
| `TieredCacheStore` with `consistency: "eventual"`, or a memory cache | the old entry, until its TTL ends or until this process gets a gap |

## Related

- [Transports](../message-bus/02-transports.md): how the bus chooses one.
- [Message bus and tiered stores](../cache/01-bus-and-tiers.md): what the caches do with a message.

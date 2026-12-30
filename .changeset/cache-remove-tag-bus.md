---
"@spinajs/cache": minor
"@spinajs/cache-orm": minor
"@spinajs/cache-redis": minor
---

The tag bus is gone; `@spinajs/message-bus` carries every invalidation. A process with `@spinajs/cache-orm` reads the table `cache_tag_log` once per poll, no longer twice.

| Removed | Use |
| --- | --- |
| `cache.bus: 'RedisTagBus'`, `RedisTagBus` | `messageBus.transport: 'RedisMessageTransport'` |
| `cache.bus: 'DbTagBus'`, `DbTagBus` | `messageBus.transport: 'DbMessageTransport'` |
| `cache.bus: 'InProcessTagBus'`, `InProcessTagBus` | `messageBus.transport: 'InProcessTransport'` |
| a `TagBus` or `TransactionalTagBus` of your own, `preferTagBus()` | a `MessageTransport` |

Remove `cache.bus` from the configuration: it is ignored.

The table `cache_tag_log` no longer has the column `stamp`. If an earlier build of 4.0 created the table, stop the old version, drop the column, then start the new one: `ALTER TABLE cache_tag_log DROP COLUMN stamp`. A process of the old version names the column in every insert, and one of the new version cannot insert while it is there.

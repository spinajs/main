---
"@spinajs/cache-orm": minor
"@spinajs/message-bus": minor
---

The tags of a write to a `@Cacheable` model, and those of `CachedModelInvalidator`, go over `@spinajs/message-bus`, no longer over the `TagBus` that `cache.bus` names.

`messageBus.transport` decides how they travel. `DbMessageTransport` writes them to `cache_tag_log` inside the transaction of the write, as `DbTagBus` did. Any other transport sends them after the commit.

`MessageBus.publishThrough(channel, tags)` sends on the connection that made the change. The message is then part of its transaction, and the listeners of this process hear it once, after the commit. `DbMessageTransport.on(driver)` gives such a connection.

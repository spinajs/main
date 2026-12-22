---
"@spinajs/queue": patch
---

`MemoryQueueClient` (`@spinajs/queue/testing`) checks its connection entry with an options schema: a string such as `'true'` works for `options.deferred`, and a wrong type or a `null` throws `InvalidConfiguration` naming the key instead of silently falling back to the default.

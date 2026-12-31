---
"@spinajs/cache-orm": minor
---

Fixed: with `cache.orm.tagLog.pollMs` above `cache.orm.tagLog.lagWindowMs`, for example one minute with the default window of 30 seconds, `DbTagBus` skipped invalidations that other processes logged in the first seconds after its start. It counted its starting point from its first poll of `cache_tag_log`, and the entries stayed until their TTL. It now counts from the moment the process started listening.

The new class `TagLogTail` reads the log for `DbTagBus`, which no longer has the protected method `now()` and the protected fields `PollMs`, `LagWindowMs` and `Batch`.

`CacheTagLog.append()` now does nothing when the table is missing from the start, and throws `CacheTagLogWriteFailed` when it fails inside a transaction. `DbTagBus` did both before, so its behaviour is the same.

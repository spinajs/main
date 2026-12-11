---
"@spinajs/cache-orm": minor
---

`DbTagBus`, the default tag bus whenever `@spinajs/cache-orm` is installed: the invalidations of a write are appended to `cache_tag_log` inside the writer's transaction, so they commit or roll back with it, are applied in the writing process right after the commit, and reach every other process through a tail of the log (`cache.orm.tagLog.pollMs`) that waits up to `cache.orm.tagLog.lagWindowMs` for a sequence that commits late. The migration `CacheTagLog_2026_11_17_00_00_00` creates the table on the default connection; a subclass with `@Migration('<connection>')` creates it on another connection with cacheable models, on every connection a `ConnectionRouter` sends cacheable models to, and on `cache.orm.tagLog.connection` when it is not the default.

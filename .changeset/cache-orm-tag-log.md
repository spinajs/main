---
"@spinajs/cache-orm": minor
---

The tags of a write inside a transaction are appended to the table `cache_tag_log` in that transaction, so they commit or roll back with it. The writing process applies them right after the commit. Every other process reads the table each `cache.orm.tagLog.pollMs`, and waits up to `cache.orm.tagLog.lagWindowMs` for a row that commits late.

The migration `CacheTagLog_2026_11_17_00_00_00` creates the table on the default connection. A subclass with `@Migration('<connection>')` creates it on another one: every connection with cacheable models, every connection a `ConnectionRouter` sends them to, and `cache.orm.tagLog.connection` when it is not the default.

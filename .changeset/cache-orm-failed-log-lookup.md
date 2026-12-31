---
"@spinajs/cache-orm": patch
---

A look-up of the table `cache_tag_log` that fails no longer counts as "the table is missing". Before, writes skipped the log for up to one `cache.orm.tagLog.pollMs`, and other processes kept old entries until their TTL. Now a write inside a transaction fails with `CacheTagLogWriteFailed`, as it does when the insert into the log fails. Outside a transaction the failure is counted, at a poll too, and `CacheTagLog.prune()` throws it.

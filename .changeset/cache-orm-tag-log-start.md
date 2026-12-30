---
"@spinajs/cache-orm": minor
---

Fixed: a process could skip invalidations of other processes. It counted its starting point from its first successful poll of `cache_tag_log`. When that poll came later than `cache.orm.tagLog.lagWindowMs`, for example because the database was not reachable at the start, older rows were skipped and the entries stayed until their TTL. A process now applies what was logged since it started listening.

`CacheTagLog.append()` now does nothing when the table is missing from the start, and throws `CacheTagLogWriteFailed` when it fails inside a transaction.

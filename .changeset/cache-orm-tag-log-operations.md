---
"@spinajs/cache-orm": minor
---

`CacheTagLog.prune()` and the hourly `TagLogRetentionTask` (`@spinajs/cache-orm/scheduler`) keep `cache_tag_log` to `cache.orm.tagLog.retentionHours`. The tag log is covered on PGlite and by two engines on one database.

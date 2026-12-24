---
"@spinajs/orm-threading": patch
---

`OrmMutex.wait()` stops checking the database when a check fails. It rejected, but went on querying until the process ended.

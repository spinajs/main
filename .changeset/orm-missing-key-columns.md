---
"@spinajs/orm": patch
---

Internal: the checks for a key value that is `null` or `undefined` (instance `update()` and `destroy()`, the unit of work's key backfill and junction writes, a relation write's owner key) share one helper. No behaviour or message changes.

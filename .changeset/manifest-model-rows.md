---
"@spinajs/manifest": patch
"@spinajs/privacy": patch
---

Internal: the cache and the tenant section of a manifest diff write their model rows with one function, and a retention is read with `parseDuration` of `@spinajs/util`.

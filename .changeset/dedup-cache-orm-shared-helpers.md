---
"@spinajs/cache-orm": patch
---

Uses the shared `unique` and `asPlainObject` from `@spinajs/util` instead of local copies and inline `[...new Set(...)]`; the tags a write or a read produces are unchanged.

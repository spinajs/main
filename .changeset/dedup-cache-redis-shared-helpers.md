---
"@spinajs/cache-redis": patch
---

Uses `settleWithin` from `@spinajs/util` to close its Redis connections instead of a local timer race; no behaviour change.

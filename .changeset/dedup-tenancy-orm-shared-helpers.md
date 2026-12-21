---
"@spinajs/tenancy-orm": patch
---

Uses the shared `isPlainObject`, `chunk`, `_concurrent`, `randomToken`, `sha256`, `packageLibDirs` of `@spinajs/util` and `rowsAffected` of `@spinajs/orm` instead of local copies; no behaviour change (a non-finite `RowsAffected` now reads as 0 in the lifecycle fence and the row deletion count).

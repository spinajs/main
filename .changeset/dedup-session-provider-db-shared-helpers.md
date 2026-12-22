---
"@spinajs/session-provider-db": patch
---

Uses `rowsAffected` of `@spinajs/orm` and `sameInstant` of `@spinajs/util` instead of local copies; a driver that reports a non-numeric `RowsAffected` now reads as 0 affected rows.

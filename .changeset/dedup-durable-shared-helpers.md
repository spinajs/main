---
"@spinajs/durable": patch
---

Uses the shared `parseDuration` (still exported from `@spinajs/durable`) and the orm `rowsAffected` instead of local copies; `parseDuration` errors now carry the field name as `fieldName`, and a non-numeric `RowsAffected` reads as 0 rows.

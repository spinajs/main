---
"@spinajs/durable": patch
"@spinajs/scheduler": major
---

`parseDuration` is no longer exported from `@spinajs/scheduler`, and `@spinajs/durable` does not export one: import it from `@spinajs/util`. Its errors carry the field name as `fieldName`. A non-numeric `RowsAffected` reads as 0 rows.

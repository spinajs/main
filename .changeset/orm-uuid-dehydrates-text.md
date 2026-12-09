---
'@spinajs/orm': major
---

`dehydrate()`, `dehydrateWithRelations()` and `toJSON()` emit a `@Uuid()` column as its dashed text instead of a 16-byte `Buffer`, so a JSON payload carries the uuid and `fill()` reads it back. Statements still write the 16 bytes.

---
'@spinajs/orm': major
---

`dehydrate()`, `dehydrateWithRelations()` and `toJSON()` emit a `@Json()` column as its value instead of JSON text, matching the response schema (`type: object`). Statements still write JSON text.

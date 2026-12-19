---
'@spinajs/orm': major
---

`OrmDriver` no longer has `schemaExists()`, `tablesIn()`, `schemaComment()`, `createSchema()`, `schemaCommentStatement()`, `schemaNameRefusal()` or `dropSchema()`. Use `driver.schema().schemaExists()`, `.tablesIn()`, `.schemaComment()`, `.createSchema(name, (s) => s.comment(text))`, `.schemaCommentStatement()`, `.schemaNameRefusal()` and `.dropSchema(name, drop)`. `schemas()` and `optionsForSchemas()` stay on the driver.

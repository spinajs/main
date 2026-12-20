---
'@spinajs/orm': minor
---

The schema builder answers the schema questions of a connection: `driver.schema().schemaExists()`, `tablesIn()`, `schemaComment()`, `createSchema(name, (s) => s.comment(text))`, `dropSchema(name, drop)`, `schemaCommentStatement()` and `schemaNameRefusal()`. `createSchema()`, `dropSchema()` and `schemaComment()` run through the new `CreateSchemaQueryBuilder`, `DropSchemaQueryBuilder` and `SchemaCommentQueryBuilder`, which hand the work to the `SchemaOperations` the engine registers and refuse with the same `NotSupported` as before without one. `SchemaOperations.create()` takes an optional comment. The driver members of the same names forward to the builder for now.

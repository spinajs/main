---
'@spinajs/orm': minor
'@spinajs/orm-postgres': minor
'@spinajs/tenancy-orm': patch
---

`OrmDriver` creates, comments and drops whole schemas: `schemaComment()`, `createSchema()`, `schemaCommentStatement()` and `dropSchema()`, through a `SchemaOperations` the driver registers; without one they throw `NotSupported` naming the driver class. PostgreSQL registers `PostgresSchemaOperations` (locked drop that answers `dropped`, `blocked` or `busy` and leaves a tombstone), and PGlite inherits it. `@spinajs/tenancy-orm` provisions and drops tenant schemas through these methods, so its tenant-schema lifecycle holds no catalog SQL or dialect checks; a connection whose driver has none refuses with `TEN006`. The protected `SchemaTenantProvisioner.quoted()` and `writeTombstone()` are removed: override `PostgresSchemaOperations.writeTombstone()` instead.

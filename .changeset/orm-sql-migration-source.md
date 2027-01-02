---
"@spinajs/orm": minor
"@spinajs/authz-orm": minor
"@spinajs/tenancy-orm": minor
---

`sqlMigrationSource({ header, className, connection, up, down })` of `@spinajs/orm` writes the source of a migration that runs finished SQL statements, and `statementSql(builder)` gives the SQL of one builder for it. `spinajs authz:rls` and `spinajs tenant:rls` both write their files with it, so a file of `authz:rls` now runs its statements through `connection.schema().raw(sql)`. Files that were generated before keep working.

**Breaking** for code written against an earlier build of `@spinajs/authz-orm` or `@spinajs/tenancy-orm` 4: `rlsMigrationSource(output, className, connection)` and `tenantRlsMigrationSource(output, className, connection)` are removed. Call `sqlMigrationSource({ header, className, connection, up: output.up, down: output.down })` of `@spinajs/orm`.

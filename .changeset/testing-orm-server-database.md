---
"@spinajs/testing-orm": minor
---

`testServerDatabase({ server: 'postgres' | 'mysql' })` creates a database on a running PostgreSQL or MySQL server and returns the `TestDatabase` that `createTestDatabase()` returns: `config`, `migrate()`, and `dispose()`, which drops it. It resolves with `undefined` when the server cannot be reached, so a suite can skip itself; `ORM_TEST_POSTGRES_REQUIRED=1` or `ORM_TEST_MYSQL_REQUIRED=1` makes that an error. `ORM_TEST_POSTGRES_HOST`, `_PORT`, `_USER`, `_PASSWORD` and the same names with `MYSQL` say where the server is. `@spinajs/orm-postgres` and `@spinajs/orm-mysql` are new optional peer dependencies.

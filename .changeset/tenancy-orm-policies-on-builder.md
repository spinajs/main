---
"@spinajs/tenancy-orm": minor
---

The tenant policies are built with the ORM schema builders and written by the connection's driver, so `@spinajs/tenancy-orm` holds no row level security SQL text. `tenantRlsStatements()` and `generateTenantRls()` take the driver first (`generateTenantRls(driver, tables, { bypassRole })`). The up migration enables and forces row level security in one statement, and the down switches both off in one statement, only while no policy is left on the table. A table name may hold `$`. `tenant:rls` asks the connection's driver whether it has row level security instead of checking for PostgreSQL.

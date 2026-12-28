---
"@spinajs/orm-mysql": patch
"@spinajs/orm-mssql": patch
"@spinajs/orm-postgres": patch
---

The MySQL, SQL Server and PostgreSQL drivers no longer list `@spinajs/configuration` as a dependency: only their tests import it. `@spinajs/orm` still brings it.

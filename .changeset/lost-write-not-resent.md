---
"@spinajs/orm-sql": patch
"@spinajs/orm-mysql": patch
"@spinajs/orm-postgres": patch
---

MySQL and PostgreSQL no longer send a write again when its connection was lost after the statement was sent: the server may have applied it, so the `OrmException` reaches the caller. Reads, and writes that got no connection, are still retried.

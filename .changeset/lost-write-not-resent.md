---
"@spinajs/orm": patch
"@spinajs/orm-sql": patch
"@spinajs/orm-mysql": patch
"@spinajs/orm-postgres": patch
---

MySQL and PostgreSQL no longer send a write again when its connection was lost after the statement was sent: the server may have applied it, so the caller gets the new `WriteOutcomeUnknown` (an `OrmException`) and should check whether the write happened before it repeats it. Reads, and writes that got no connection, are still retried. MySQL no longer hands a connection that was just lost to the next waiting caller.

---
"@spinajs/orm-mysql": patch
"@spinajs/orm-postgres": patch
---

`transaction()` on a MySQL or PostgreSQL connection without a pool rejects with `OrmException: connection <Name> is not connected` instead of a `TypeError`. On PostgreSQL the wait of a transaction for its client now counts in `orm_pool_acquire_seconds`.

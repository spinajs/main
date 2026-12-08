---
"@spinajs/orm-postgres": patch
---

The refusals of a transaction PostgreSQL aborted (a `COMMIT` answered `ROLLBACK`), of one whose `ROLLBACK TO SAVEPOINT` failed, and of one with a statement that got no answer from the server throw `TransactionAborted` (from `@spinajs/orm`, a subclass of `OrmException`), so a retry loop can tell them from a statement error and retry the whole transaction.

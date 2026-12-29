---
"@spinajs/orm-sql": patch
"@spinajs/orm-sqlite": patch
"@spinajs/orm-postgres": patch
---

A copy of a query keeps the class of a statement you registered for a connection: a subclass of `SqlBetweenStatement` and of the other shipped statements no longer turns back into its parent class, so it needs no `clone()` of its own.

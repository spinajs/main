---
"@spinajs/orm": minor
---

`QueryResultCache`: the port a query cache implements. When one is registered, every select except a stream, a locking read, a select that called `onPrimary()`, the populate selects of those two and a migration's select passes it after the `beforeQueryExecution` hooks and before the driver, with the compiled statement; it answers rows, a miss (`ResultCacheMiss`) that receives the driver's rows, or nothing; a hit skips the driver and still runs the after hooks and hydration. The statement is compiled once per execution and the driver runs that compilation. `populatedFrom(query)` names the select a populate query was created for, `IOrmRelation.SourceQuery` the select a relation belongs to, and `OrmDriver.sessionSettingsInScope()` the session settings a statement would run with. With no cache registered nothing changes.

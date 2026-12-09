---
"@spinajs/orm": minor
---

Write hints: the member `writeHints` of a write builder's `Context` carries the rows the statement changes as `WriteHint { key, before?, after? }`, where `key` is the row's primary key as the model holds it. The instance `update()` and `destroy()` and the unit of work set it from the loaded snapshot, with no extra query; inserts and statements written by hand carry none. `OrmDriver.writtenTables()` lists the tables the transaction in scope has written (`OrmDriver.recordWrite()` adds to it, before the statement runs; a savepoint rollback leaves them listed). Nothing in the ORM reads either; a query cache does.

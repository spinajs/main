---
"@spinajs/orm": patch
---

The static `Model.insert()` is typed `Promise<IUpdateResult>`, which is what it returns: it runs the statement. It was typed `InsertQueryBuilder`, so `Model.insert(row).database('other')` or `.orIgnore()` compiled and then failed at run time with "is not a function"; such a call no longer compiles. An empty array resolves `{ RowsAffected: 0, LastInsertId: 0 }` instead of `undefined`. See the upgrade guide.

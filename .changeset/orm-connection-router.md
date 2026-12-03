---
"@spinajs/orm": minor
---

A `ConnectionRouter` port decides which registered connection a lookup by name gets: the `'OrmConnection'` factory asks it, and model queries, `modelDriver()`, `ormConnection()`, relations, units of work, `Model.driver()`, `Model.transaction()` and `executeSql()` pass their model through `routedConnection(model, base)`. The default answers the name asked for. `ConnectionRouter.hasOwnTable(model)` lets a router keep a model out of the boot table read, and `Orm.reloadTableInfo({ models, schema })` reads tables from a named schema. A unit of work treats a member whose connection lookup answers the root driver as on the root connection.

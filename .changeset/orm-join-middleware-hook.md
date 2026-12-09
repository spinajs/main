---
"@spinajs/orm": minor
"@spinajs/orm-sql": patch
---

`QueryMiddleware` gains the optional hook `onJoin(join)`. It is called for every table a select joins (a to-one populate at any depth, a join the caller wrote, a join inside a populate callback, a many-to-many target, which now carries `join.relation`), each time the select's SQL is built, and `join.on(function () { ... })` adds a condition to that join's `ON`, in brackets of its own. Nothing is kept on the builder, so a clone and every page of `stream()` read the middleware again. A raw join and the join of a recursive query to itself are not asked. Without a middleware that implements `onJoin` the SQL of every join is unchanged.

`join.executing` is `true` when the SQL is built for a statement a driver is about to run and `false` when `toDB()` is called to print a query. `SqlDriver` marks its compile with the new export `asExecutionBuild()`; a driver that does not extend `SqlDriver` wraps the compile of the statement it runs in `asExecutionBuild()` too, or its joins read `executing: false`. A select written into a view body, a table-clone filter or an event action is compiled with `asExecutionBuild(compile, false)` and reads `executing: false`.

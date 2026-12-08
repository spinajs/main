---
"@spinajs/orm": minor
"@spinajs/orm-sql": patch
---

A query middleware can be registered for some queries only: `@Injectable(QueryMiddleware, { when: forQueries({ models, tables, methods }) })`. A builder resolves `Array.ofType(QueryMiddleware).for(builder.QueryTarget)`, so a middleware whose condition does not match its model, table and query method is neither built nor held by it; `setTable()` and `from()` resolve again when the table changes. `onJoin` asks the middlewares registered for the joined model and table, plus the ones attached to the select, once per joined table per SQL build. A middleware registered without `when` is in every builder and asked for every join, as before.

`QueryMethod.TRUNCATE` is new and reported by the truncate builder; the other schema builders report `QueryMethod.SCHEMA`. A builder class of your own with its own query method declares it as a getter, `protected get queryMethod(): QueryMethod`, not a field. `Model.truncate()` builds a truncate without a model; name its table in `tables`. The list resolved for a query includes `@NewInstance()` and factory registrations, which the plain `Array.ofType(QueryMiddleware)` leaves out.

---
"@spinajs/authz-orm": major
---

`AccessListMiddleware` is no longer registered for every query builder. `.accessible()`, `.within()`, `.unscoped()`, `.withAccess()` and `.withFields()` attach it to the builder they mark (`builder.attachMiddleware()`), and a clone keeps it. Behaviour change: an application that replaced the middleware with `DI.register(MyList).as(QueryMiddleware)` registers it `.as(AccessListMiddleware)` instead. The runtime guard rejects a builder that carries `Context.authz` without the middleware (`AuthzConfigError`), in every mode. A mark set from a query middleware's `beforeQueryExecution`, on the query it is running or on the statement around a sub-query, throws `InvalidOperation` instead of being dropped.

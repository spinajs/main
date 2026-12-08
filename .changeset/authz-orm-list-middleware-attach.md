---
"@spinajs/authz-orm": major
---

`.accessible()`, `.within()`, `.unscoped()`, `.withAccess()` and `.withFields()` called from a query middleware's `beforeQueryExecution`, on the query it is running or on the statement around a sub-query, throw `InvalidOperation` instead of being applied (a hook ordered before the list middleware) or dropped without a sign (one ordered after it, or a sub-query's hook). The runtime guard rejects, in every mode, a query of an `@AccessResource` model that carries `Context.authz` but holds no `AccessListMiddleware` (marks written by hand on a builder made before its model was registered) with `AuthzConfigError`.

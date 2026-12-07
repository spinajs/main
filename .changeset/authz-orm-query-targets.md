---
"@spinajs/authz-orm": patch
---

The four query middlewares are registered for the queries they act on, so other builders no longer hold them. `AccessListMiddleware`: every query of an `@AccessResource` model or a subclass of one. `AccessGuardMiddleware`: the selects, updates and deletes of those models. `PastModelResourceWriteGuard`: every insert, update, delete and truncate, with or without a model. `SubQueryMarksMiddleware`: every select, update and delete. Each hook keeps its own checks, so a subclass registered with a plain `@Injectable(QueryMiddleware)`, which does not inherit the condition, still acts on the same queries. A builder made before `registerAccessResource()` registered its model holds no access list; `.accessible()`, `.unscoped()`, `.within()`, `.withAccess()` and `.withFields()` on such a builder now throw `AuthzConfigError` instead of leaving the mark unapplied.

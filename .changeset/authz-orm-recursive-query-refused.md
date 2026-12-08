---
"@spinajs/authz-orm": patch
---

`.accessible()`, `.within()`, `.withAccess()` and `.withFields()` on a select that calls `withRecursive()` throw `AuthzConfigError`: at the call, or when the query runs if the mark came before `withRecursive()`, before any SQL is sent. The recursive part of such a query is built without the where, so the access filter reached only the start rows and `Node.query().where('id', root).withRecursive('parent_id', 'id').accessible('node:read')` returned the descendants the caller may not read. `.unscoped(reason)` is still allowed.

The runtime guard no longer takes a recursive query anchored on one key (`where('id', root).withRecursive(...)`, or a `@Recursive()` populate of one row) for a single-object load: it reads the whole subtree, so in `test` it throws `AuthzConfigError` (`a recursive select of <Model> ... runs without .unscoped(reason) or runAs(SYSTEM)`) and in `development` it warns, inside a route too.

---
"@spinajs/authz-orm": minor
---

`.accessible()`, `.within()` and `.unscoped()` on a query that is used as a sub-query (`whereExist`, `whereNotExists`, `whereIn`, `whereNotIn`, with a query or inside a belongsTo or hasMany relation callback) act on that sub-query when the outer statement runs: the access plan of the principal the statement runs as is written into the sub-query, and `.unscoped()` is audited. In 3.x such a mark was dropped without a sign, so the statement read through rows the caller may not see. `.withAccess()` and `.withFields()` on a sub-query, which 3.x also dropped, now throw `AuthzConfigError`; a route's `fields: 'filter-rows'` adds nothing to a sub-query, and a filtering mark on a sub-query of a relation list's `sync()` statement throws `AuthzConfigError`. A mark on a recursive sub-query (`withRecursive()`) throws `AuthzConfigError`: it would filter the start rows only. A sub-query without a mark is unchanged.

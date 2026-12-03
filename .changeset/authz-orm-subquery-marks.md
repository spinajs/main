---
"@spinajs/authz-orm": minor
---

`.accessible()`, `.within()` and `.unscoped()` on a query that is used as a sub-query (`whereExist`, `whereNotExists`, `whereIn`, `whereNotIn`, with a query or inside a belongsTo or hasMany relation callback) act on that sub-query when the outer statement runs: the access plan of the principal the statement runs as is written into the sub-query, and `.unscoped()` is audited. Before, a statement with such a mark on a sub-query was refused. `.withAccess()` and `.withFields()` on a sub-query throw `AuthzConfigError`, a route's `fields: 'filter-rows'` adds nothing to one, and a filtering mark on a sub-query of a relation list's `sync()` statement throws `AuthzConfigError`. A sub-query without a mark is unchanged.

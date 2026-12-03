---
"@spinajs/orm": major
"@spinajs/orm-sql": patch
"@spinajs/authz-orm": patch
---

A select used as a sub-query (`whereExist`, `whereNotExists`, `whereIn`, `whereNotIn` with a query or a relation name, at any depth, also inside a group, a join callback, a condition column or a to-one populate callback) now runs `beforeQueryExecution` of its own query middlewares when the statement around it executes, after that statement's own before hooks and before the SQL is built. A middleware attached to the sub-query with `attachMiddleware()` runs there too, with the rest of its list. While the sub-queries run their hooks, `attachMiddleware()` and `removeMiddleware()` on the statement throw `InvalidOperation`, as during the statement's own hooks.

Behaviour change: a `QueryMiddleware` that filters selects in `beforeQueryExecution` now filters sub-queries too (`query.CorrelationSource !== undefined` tells one from a statement). A query attached to another query can no longer be executed, streamed, counted or paged on its own (`InvalidOperation`; `clone().correlateWith(undefined)` gives a copy that runs). Each execution runs a sub-query's hooks again, a second `stream()` of one builder included. A statement that executes with a sub-query attached inside a `Lazy` callback rejects with `InvalidOperation`. orm-sql: a `Lazy` condition inside a where group (written there, or moved there by a middleware) compiles against the query the group belongs to, also after a clone of that query; before, it threw `TypeError`. authz-orm: the runtime guard does not judge a sub-query, and `.unscoped(reason)` on a sub-query writes its `unscoped` audit entry.

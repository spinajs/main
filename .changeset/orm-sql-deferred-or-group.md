---
"@spinajs/orm-sql": patch
---

An `OR` next to a `Lazy` where condition, or inside its callback, keeps its meaning. Before, the `Lazy` statements were emitted after every other statement and joined with `AND`, so `where(lazy).orWhere(b)` compiled to `b AND <lazy>`, `orWhere(lazy).where(b)` to `b OR <lazy>`, and a callback with `where(a).orWhere(b)` to `a AND b`. Such queries now return other rows than before: the ones the chain was written to select. Lists whose connectors are all `AND` compile to the same SQL as before, except that a `Lazy` callback adding more than one condition is now bracketed (`( a AND b )`, the same rows), and the conditions the ORM adds (scopes, keyset predicates, the `whereExist()` correlation) stay ANDed outside the group. A `Lazy` callback that adds an aggregate column condition throws `InvalidArgument`; it used to be written into `WHERE` instead of `HAVING`. Patch: the change fixes queries whose SQL contradicted the chain they were built from.

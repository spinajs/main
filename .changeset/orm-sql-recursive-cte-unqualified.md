---
"@spinajs/orm-sql": patch
---

A recursive query (`withRecursive()`, a `@Recursive()` populate) on a connection with a `Database` (or, on PostgreSQL, an `Options.Schema`) referenced its CTE as `<db>.recursive_cte`, which the server reads as a table that does not exist; the CTE reference is now never qualified.

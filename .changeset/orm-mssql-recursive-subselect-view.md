---
"@spinajs/orm-mssql": patch
---

A recursive query (`withRecursive()`) used as a `whereIn()` / `whereExist()` sub-select or as a `createView()` body is refused with `NotSupported` before anything is sent. It compiled to `IN ( WITH recursive_cte ... OPTION (MAXRECURSION 1000) )` or `CREATE VIEW ... OPTION (MAXRECURSION 1000)`, which SQL Server rejects: T-SQL allows a CTE only at the start of a statement, and a view cannot carry the recursion limit (without it a query over the view would fail on a tree deeper than 100 levels). A recursive query that is the statement keeps `OPTION (MAXRECURSION 1000)`. Run the recursive query first and pass its keys to `whereIn()`.

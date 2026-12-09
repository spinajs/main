---
"@spinajs/orm-mysql": patch
---

`distinct()` on a recursive query (`withRecursive()`) now throws `NotSupported` before anything is sent, as on SQL Server: MySQL forbids `DISTINCT` in the recursive member of a CTE, and the query failed at the server. The driver registers `MySqlSelectQueryCompiler` (exported) as its `SelectQueryCompiler`.

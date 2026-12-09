---
"@spinajs/orm-mssql": patch
---

Recursive queries (`withRecursive()`, `@Recursive()` populates) run on SQL Server, up to 1000 levels (`OPTION (MAXRECURSION 1000)`); a deeper tree or a cycle fails with the server's "maximum recursion 1000 has been exhausted" error. They used to fail with `Incorrect syntax near 'recursive_cte'`, not with the DI error the docs claimed. `distinct()` on a recursive query is refused with `NotSupported`, since T-SQL forbids `DISTINCT` in the recursive member. Patch: every call that changes failed at the server before.

---
"@spinajs/orm-mssql": patch
"@spinajs/orm-sql": patch
---

`avg()` of an integer column keeps its fraction on SQL Server: 32.25 instead of 32. The aggregates of `@spinajs/orm-http`
use the same statement.

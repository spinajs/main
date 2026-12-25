---
"@spinajs/orm-mysql": patch
"@spinajs/orm-mssql": patch
---

`Wrapper.DateTime()` works on MySQL and SQL Server, and `Wrapper.Date()` on SQL Server, where it is the UTC date. They compiled to `DATETIME()` and `DATE()`, functions those engines do not have.

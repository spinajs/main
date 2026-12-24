---
"@spinajs/orm-mssql": patch
---

A transaction, statement or stream on a SQL Server connection that is not open now fails with an `OrmException` that names the connection (`inner.code` is `ENOTOPEN`) instead of a raw `TypeError`.

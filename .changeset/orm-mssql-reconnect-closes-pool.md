---
"@spinajs/orm-mssql": patch
---

`connect()` on a connected driver, which the health check calls after a failed probe, closes the pool it replaces instead of leaving it open, and keeps the current pool when the new one cannot connect. The first statement of a SQL Server connection added with `Orm.addConnection()` no longer hangs.

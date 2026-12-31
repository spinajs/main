---
"@spinajs/orm": patch
"@spinajs/orm-mssql": patch
---

A connection closed by `disconnect()` or `Orm.dispose()` stays closed until `connect()` is called: a statement that loses its connection at that moment, a statement issued later and a health probe no longer open a new pool, which nothing closed. The statement rejects with the connection error. The SQL Server driver now reports `Connected` and `Disconnected` in `Lifecycle.State` from `connect()` and `disconnect()`, as the other drivers do, so its read replicas serve selects from boot instead of from their first successful probe.

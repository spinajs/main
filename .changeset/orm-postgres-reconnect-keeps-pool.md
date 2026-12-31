---
"@spinajs/orm-postgres": patch
---

A reconnect opens the new pool first and then replaces the old one, as the MySQL and SQL Server drivers do. Statements and transactions keep working while the old pool finishes the work it has, and callers that already wait for one of its clients are served. Before, the connection had no pool from the start of a reconnect until the last running transaction ended. When the server refuses the new pool, the driver keeps the one it has. A `disconnect()` while the first `connect()` or a reconnect still opens its pool leaves no pool open: that `connect()` rejects.

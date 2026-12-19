---
'@spinajs/electron': minor
---

The renderer's `driver.schema().tableInfo()` is answered by the main process over `callOnOrmSchema` (`connection.schema().tableInfo()`), like `schemaExists()` and `tablesIn()`. A renderer that called `callOnOrmConnection(connection, 'tableInfo', ...)` by hand calls `callOnOrmSchema(connection, 'tableInfo', ...)` now.

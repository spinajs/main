---
'@spinajs/electron': major
---

The renderer's `driver.schema().tableInfo()` is answered by the main process over `callOnOrmSchema` (`connection.schema().tableInfo()`), like `schemaExists()` and `tablesIn()`. The renderer `Orm` reads every model's table this way at boot, so a custom preload must expose `callOnOrmSchema` and allow `tableInfo` through it; a preload that exposes only `call`, `callSync` and `callOnOrmConnection` fails every renderer boot. A renderer that called `callOnOrmConnection(connection, 'tableInfo', ...)` by hand calls `callOnOrmSchema(connection, 'tableInfo', ...)` now.

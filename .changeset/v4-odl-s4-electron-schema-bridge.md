---
'@spinajs/electron': minor
---

The renderer ORM bridge registers `RendererSchemaQueryBuilder`: `driver.schema().schemaExists()` and `tablesIn()` in the renderer are answered by the main process through the new IPC call `callOnOrmSchema(connection, method, ...args)`, which runs `connection.schema()[method](...args)` for a method that returns a promise and refuses any other member. The bridge no longer overrides `schemaExists()` and `tablesIn()`; a renderer that called `callOnOrmConnection(connection, 'schemaExists' | 'tablesIn', ...)` by hand calls `callOnOrmSchema(connection, 'schemaExists' | 'tablesIn', ...)` now.

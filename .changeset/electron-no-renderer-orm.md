---
"@spinajs/electron": major
---

Breaking: the renderer has no ORM any more. `ElectronRendererOrm`, `RendererOrmDriverBridge`, `RendererSchemaQueryBuilder`, the `orm-driver-*` registrations of the renderer entry, `callOnOrmConnection()` and `callOnOrmSchema()` of `window.ipc.__spinaJsIpcBridge` and their channels in the main process are removed. Model queries never returned rows there, every connection was the first configured one, and `transaction()` ran without a transaction. The package no longer depends on `@spinajs/orm` and `@spinajs/orm-sql`.

What to do: put the query into a service of the main process and call it by name, `window.ipc.__spinaJsIpcBridge.call('list', 'InvoiceService', [], 2026)`. Take these two functions out of your own preload script and out of its allowlist. A main process that got `@spinajs/orm` only through this package installs it itself.

`electron` is now a peer dependency, `>=22.0.3`: the main entry imports it at run time, and your application provides it as before.

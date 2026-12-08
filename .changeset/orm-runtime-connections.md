---
"@spinajs/orm": minor
"@spinajs/orm-sql": patch
---

`Orm.addConnection(name, options, lifetime?)` registers a connection after boot and `Orm.removeConnection(name)` takes it away. Such a connection opens before its first statement or transaction, closes after `idleCloseMs` without use and opens again on demand; `maxOpen` removes the least recently used idle run-time connections that were added with `maxOpen`, or throws `RuntimeConnectionLimit`; `prepare` resolves the options before each open. A removed connection never reconnects. `OrmDriver` gains `deferConnect()`, `Deferred`, `Idle`, `LastUse`, `closeIfIdle()` and `retire()`. A native cursor (`stream()`) counts as use until it is closed. Connections created at boot behave as before.

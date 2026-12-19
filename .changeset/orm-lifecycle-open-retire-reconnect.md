---
"@spinajs/orm": minor
"@spinajs/orm-mysql": minor
"@spinajs/orm-postgres": minor
"@spinajs/orm-pglite": minor
"@spinajs/orm-sqlite": minor
---

`ConnectionLifecycle` opens a connection added at run time on first use, closes it when idle, retires it and reconnects after a transport failure (`deferConnect`, `Deferred`, `Idle`, `LastUse`, `opened`, `whenOpen`, `trackUse`, `closeIfIdle`, `retire`, `withReconnect`). `isRetryableError(err)` is a public engine hook on every driver.

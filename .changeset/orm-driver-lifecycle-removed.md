---
"@spinajs/orm": major
"@spinajs/orm-sql": major
"@spinajs/orm-sqlite": major
"@spinajs/orm-mysql": major
"@spinajs/orm-postgres": major
"@spinajs/orm-pglite": major
"@spinajs/orm-mssql": major
"@spinajs/electron": major
---

`OrmDriver` and every driver class that extends it (the SQL, SQLite, MySQL, PostgreSQL, PGlite, MSSQL and electron drivers) no longer have the public `State`, `deferConnect()`, `Deferred`, `Idle`, `LastUse`, `closeIfIdle()`, `retire()`, `startHealthCheck()`, `stopHealthCheck()`, `publishPoolMetrics()`, `observeAcquireSeconds()`, nor the protected `setState()`, `opened()`, `trackUse()`, `withReconnect()`, `resolvedPoolOptions()`, `resolvedResilienceOptions()`, `runHealthCheck()`. They are all on `driver.Lifecycle` now, public there except the protected `runHealthCheck()`: `driver.Lifecycle.State`, `driver.Lifecycle.startHealthCheck()`, `this.Lifecycle.setState(...)` in a driver's `connect()`. `poolMetrics()` and `isRetryableError()` stay engine hooks on the driver. A driver subclass that overrode one of the removed protected members (for example `setState()` to observe state changes) is no longer called: override or wrap the `ConnectionLifecycle` member instead.

---
"@spinajs/orm": major
---

`OrmDriver` no longer has `State`, `deferConnect()`, `Deferred`, `Idle`, `LastUse`, `closeIfIdle()`, `retire()`, `startHealthCheck()`, `stopHealthCheck()`, `publishPoolMetrics()`, `observeAcquireSeconds()`, nor the protected `setState()`, `opened()`, `trackUse()`, `withReconnect()`, `resolvedPoolOptions()`, `resolvedResilienceOptions()`, `runHealthCheck()`. Use `driver.Lifecycle`: `driver.Lifecycle.State`, `driver.Lifecycle.startHealthCheck()`, `this.Lifecycle.setState(...)` in a driver's `connect()`. `poolMetrics()` and `isRetryableError()` stay engine hooks on the driver. A driver subclass that overrode one of the removed protected members (for example `setState()` to observe state changes) is no longer called: override or wrap the `ConnectionLifecycle` member instead.

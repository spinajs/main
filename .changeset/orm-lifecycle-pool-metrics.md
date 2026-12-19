---
"@spinajs/orm": minor
---

`ConnectionLifecycle` publishes the pool gauges and the acquire-time histogram (`publishPoolMetrics`, `observeAcquireSeconds`). `poolMetrics()` stays the driver's engine hook.

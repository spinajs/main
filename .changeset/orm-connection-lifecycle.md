---
"@spinajs/orm": minor
---

`OrmDriver.Lifecycle` holds a `ConnectionLifecycle`, one per driver, resolved from the driver's container: the connection's state and its pool and resilience settings. The driver's own members forward to it for now.

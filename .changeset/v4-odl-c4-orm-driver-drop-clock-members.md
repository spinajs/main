---
'@spinajs/orm': major
'@spinajs/orm-sql': minor
---

`OrmDriver` no longer has `now()`, `ago()` or `epochMillis()`: use `driver.clock().now()`, `.ago(amount, unit)` and `.epochMillis()`. `NowExpression` is removed, and so are `SqlExpressions.ago()` and `SqlExpressions.epochMillis()`: a driver's clock query builder holds that SQL. A driver that registers no clock refuses `now()`, `ago()` and `epochMillis()` with `NotSupported`.

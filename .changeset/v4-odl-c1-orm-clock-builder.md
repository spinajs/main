---
'@spinajs/orm': minor
'@spinajs/orm-sql': minor
---

`driver.clock()` returns the connection's `ClockQueryBuilder`: `now()` and `ago(amount, unit)` return a `ClockExpression`, a `RawQuery` of the dialect's database time usable wherever a `RawQuery` is, and `epochMillis()` reads the database time in epoch milliseconds. `@spinajs/orm-sql` adds `SqlClockQueryBuilder`, which runs the read that `SqlDriver.epochMillis()` ran. `driver.now()`, `driver.ago()` and `driver.epochMillis()` forward to the clock for now.

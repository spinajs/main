---
'@spinajs/orm': minor
'@spinajs/orm-sql': minor
---

`driver.clock()` returns the connection's `ClockQueryBuilder`: `now()` and `ago(amount, unit)` return a `ClockExpression`, a `RawQuery` of the dialect's database time usable wherever a `RawQuery` is, and `epochMillis()` reads the database time in epoch milliseconds. The builder validates its arguments and takes the dialect's SQL from the connection's `ClockQueryCompiler`, which a driver registers `.as(ClockQueryCompiler)`; the base compiler reads `NowExpression` and `SqlExpressions` for now. `@spinajs/orm-sql` adds `SqlClockQueryBuilder`, which runs the compiled epoch read as `SqlDriver.epochMillis()` did. `driver.now()`, `driver.ago()` and `driver.epochMillis()` forward to the clock for now.

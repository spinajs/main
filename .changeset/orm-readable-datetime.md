---
"@spinajs/orm": minor
"@spinajs/orm-sql": minor
"@spinajs/orm-sqlite": minor
"@spinajs/orm-postgres": minor
"@spinajs/orm-mysql": minor
"@spinajs/orm-mssql": minor
---

The where builder gains `whereReadableDatetime(column)`: the column holds a datetime the driver reads back as a valid date, so NULL and a value the database stores but the converter cannot read (a PostgreSQL infinity or a date past JavaScript's range, a MySQL zero day or month, SQLite text the converter does not parse) do not match, and `whereNot()` of it finds them. Each dialect writes the condition through the new `SqlExpressions.readableDatetime(expression)`; SQL Server's datetime types hold no such value, so there it is `IS NOT NULL`. A driver whose expressions do not implement it throws `NotSupported`.

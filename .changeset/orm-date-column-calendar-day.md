---
"@spinajs/orm-sql": minor
"@spinajs/orm-mysql": minor
"@spinajs/orm-mssql": minor
"@spinajs/orm-postgres": patch
"@spinajs/orm-sqlite": minor
---

A `DATE` column holds the calendar day of the value in its own zone on MySQL, SQL Server and SQLite too, as on PostgreSQL.
They stored the UTC day before, so `2026-06-01T00:30+14:00` became `2026-05-31`. A `Date` gives the day in the zone of the
process. MySQL with a `TimeZone` other than UTC keeps the day in that zone.

A `DateTime` given to a model constructor or `create()` keeps its zone instead of being converted to UTC.

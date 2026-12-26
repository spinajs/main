---
"@spinajs/orm-sqlite": minor
---

`date()` in a migration declares a `DATE` column instead of `TEXT`, so it stores the calendar day (`2026-06-01`) as the other
databases do, and not a whole instant. A table created before keeps its `TEXT` column and its instants: change the column
with `table.date('Day').modify()` and cut the stored values with `UPDATE t SET Day = substr(Day, 1, 10)`.

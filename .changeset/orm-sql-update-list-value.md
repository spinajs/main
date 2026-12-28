---
"@spinajs/orm-sql": patch
---

A query `update()` binds a value that is a list as one value, as `insert()` does. It bound each element on its own, so an update of a Postgres array column failed and the values of the condition moved.

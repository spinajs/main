---
"@spinajs/orm-sql": patch
---

A recursive query with an aggregate or grouping (`count()`, `min()`, `max()`, `sum()`, `avg()`, `groupBy()`, or a `having` condition) now fails before it is sent, with a `NotSupported` naming the cause; it always failed at the server.

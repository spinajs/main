---
"@spinajs/orm-sql": patch
---

A recursive query with a sort (`orderBy()`, `orderByDescending()`, `order()`, or a sort in a recursive populate's callback) now fails before it is sent, with a `NotSupported` naming the cause; it always failed at the server.

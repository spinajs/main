---
"@spinajs/orm-sql": patch
---

A recursive query with paging (`take()`, `skip()`, `first()`, `selectCount()`, `paginate()`) now fails before it is sent, with a `NotSupported` naming the cause; it always failed at the server.

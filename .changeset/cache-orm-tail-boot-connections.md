---
"@spinajs/cache-orm": patch
---

The reader of the cache tag log and its clean-up leave out connections added at run time with `Orm.addConnection()`, such as the connection `@spinajs/tenancy-orm` opens per tenant in schema mode. The reader no longer logs a failed poll per tenant connection and second, and the hourly clean-up no longer fails at the first of them. An invalidation written on a tenant's connection still reaches the other processes through the log of its base connection.

A run-time connection to another database is not read or pruned any more: declare it in `db.Connections`, or set `messageBus.transport` to a transport that does not depend on the connection, such as `RedisMessageTransport` of `@spinajs/cache-redis`.

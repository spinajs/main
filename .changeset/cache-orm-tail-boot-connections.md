---
"@spinajs/cache-orm": patch
---

The reader of the cache tag log and its clean-up leave out connections added at run time with `Orm.addConnection()`, such as the connection `@spinajs/tenancy-orm` opens per tenant in schema mode. They no longer log a failed poll per tenant connection and second, stop pruning at the first of them, or keep an idle one open. An invalidation written on a tenant's connection still reaches the other processes through the log of its base connection.

A run-time connection to a separate database was read and pruned before and is not any more: other processes keep the entries its writes invalidate until their TTL. If your application adds such connections, name each one on its cacheable models with `@Connection()`, or, with a database per tenant, set `messageBus.transport` to a transport that does not depend on the connection, such as `RedisMessageTransport` of `@spinajs/cache-redis`.

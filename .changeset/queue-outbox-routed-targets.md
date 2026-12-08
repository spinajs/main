---
"@spinajs/queue": minor
---

With the outbox enabled, `emit()` looks the outbox connections up on every call, through the ORM's connection router, instead of once per process. Inside a tenant of a schema-mode application (`@spinajs/tenancy-orm`) the row is written in the transaction of the tenant's connection and commits or rolls back with the tenant's rows. A transaction open on a connection added after the first emit is refused with `OutboxConnectionNotCovered`, as one on a boot connection always was. Inside a schema-mode tenant, `emit()` inside a transaction opened on the base connection (a driver kept from boot) is now refused with `InvalidOperation`; open the transaction inside the tenant scope. `outboxTargets(orm, names, lookup?)` takes an optional lookup. Without a connection router the drivers are the same as before.

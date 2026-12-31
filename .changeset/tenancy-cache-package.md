---
"@spinajs/tenancy-cache": minor
---

New package `@spinajs/tenancy-cache`. Importing it does two things.

**The tenant is part of every key of `@spinajs/cache`.** `TenantCacheScope` answers `['tenant:<id>']` inside a tenant, `null` (nothing is cached) across all tenants or when the scope cannot be read, and no segment without a scope, where every call without a scope shares one space that no tenant reads.

**Every process forgets a changed tenant.** `MessageBusTenantChangeBus` sends each change over `@spinajs/message-bus` as the tag `tenancy:registry:<id>`. `tenantChangeTag(tenant?)` names the tag: a cache entry that carries it is dropped by the same change, also in a store that processes share.

- Import `@spinajs/cache-orm` or `@spinajs/cache-redis` to reach the other processes, and finish its setup: the migration of `@spinajs/cache-orm`, or `cache.redis`. Each registers its transport. With both, set `messageBus.transport` to `DbMessageTransport` or `RedisMessageTransport`. Without it the application does not start.
- A process that may have missed changes, at its start or after a lost connection, forgets every tenant once.
- A message that the transport refuses is logged as an error and counted as `messageBus.publishFailed`. It does not fail `tenantChanged()`, and `tenancy.registryCacheMs` stays the limit for the other processes.
- Listeners of the `TenantChangeBus` may hear one change several times.

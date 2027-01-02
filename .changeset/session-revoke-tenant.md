---
"@spinajs/authn-session": major
"@spinajs/session-provider-db": minor
"@spinajs/session-provider-redis": minor
"@spinajs/session-provider-dynamodb": minor
---

A session row keeps the tenant it is bound to (`ISession.Tenant`: the column `user_sessions.Tenant` with its index in the db store, an index set in the redis store, an attribute in the dynamodb store). `SessionProvider.deleteByTenant(tenant)` and `DefaultSessionIssuer.revokeTenant(tenant)` end every session bound to a tenant and answer how many live ones they ended; `revokeTenant` refuses `'*'`, `null`, `undefined` and any other value that is no tenant id. `deleteByTenant` is abstract: a store of your own has to implement it. The db store needs the migration `UserSessionTenant_2026_12_04_00_00_00`.

---
"@spinajs/http": minor
---

`@RateLimit` keys carry the request's tenant: of the registered `IdempotencyScopePart` parts, only the one written `tenant:<id>` (registered by `@spinajs/tenancy-http`) enters a rate-limit key, percent-encoded; an application's own parts never do, so a client cannot buy a budget per value of one (a limit per such a value is a `key`). Without a tenant part the key is unchanged. `@RateLimit({ by: 'tenant' })` counts a whole tenant; a request with no tenant is counted per address. `@RateLimit({ shared: true })` keeps the tenant out of its key, so one client is counted once across tenants. A limit whose configuration root is branched (`Configuration.isBranched`) is read on every request. Installing `@spinajs/tenancy-http` restarts the rate-limit counters once, because the keys change.

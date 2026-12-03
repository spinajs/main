---
"@spinajs/http": minor
---

`@RateLimit` keys carry the registered `IdempotencyScopePart` parts (the tenant, with `@spinajs/tenancy-http`), each percent-encoded; with none the key is unchanged. `@RateLimit({ by: 'tenant' })` counts a whole tenant, the part written `tenant:<id>` and no other part; a request with no tenant is counted per address. `@RateLimit({ shared: true })` keeps the parts out of its key, so one client is counted once across tenants. A limit whose configuration root is branched (`Configuration.isBranched`) is read on every request. Installing `@spinajs/tenancy-http` restarts the rate-limit counters once, because the keys change.

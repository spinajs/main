---
"@spinajs/tenancy": patch
---

An admission no longer puts older settings of a tenant back. `admitTenant()` could read the tenant before a write of its settings and end after `loadTenantSettings()` had loaded the new ones; the process then answered the old settings until the next read, up to `tenancy.registryCacheMs` later. The settings whose read started last are kept now, whichever read ends last. The same holds for `forEachTenant()`: settings loaded after its run started are not replaced by the ones it listed before.

---
'@spinajs/tenancy': minor
---

Configuration overrides per tenant on configuration branches: `TenantBranchResolver` reads the branch `tenant:<id>` inside a tenant scope, and `TenantBranchProvider` answers the admitted tenant's settings at the paths of `tenancy.config.overridable` (new key, default `[]`). New: `TenantSettings`, `loadTenantSettings`, `checkTenantSettings`, `TenantSettingsUnavailable`. Without overridable paths and without `tenant:*` branches in any source, no read answers differently.

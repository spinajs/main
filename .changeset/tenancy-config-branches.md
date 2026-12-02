---
'@spinajs/tenancy': minor
---

Configuration overrides per tenant on configuration branches: `TenantBranchResolver` reads the branch `tenant:<id>` inside a tenant scope, and `TenantBranchProvider` answers the admitted tenant's settings at the paths of `tenancy.config.overridable` (new key, default `[]`). New: `TenantSettings`, `loadTenantSettings`, `checkTenantSettings`, `TenantSettingsUnavailable`. Without overridable paths and without `tenant:*` branches in any source, no read answers differently. One thing changes whatever `tenancy.config.overridable` holds: a request admitted into a tenant reads the branch `tenant:<id>`, so the `@spinajs/configuration-http` api, which serves the shared rows only, answers it 403 (`ConfigScopeRefused`); call that api outside a tenant scope or across all tenants.

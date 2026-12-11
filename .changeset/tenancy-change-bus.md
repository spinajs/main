---
"@spinajs/tenancy": minor
"@spinajs/tenancy-orm": patch
---

`@spinajs/tenancy`: `TenantChangeBus` (default `InProcessTenantChangeBus`) and `tenantChanged(tenant?)`; `TenancyServices` makes its registry cache forget every tenant the bus announces, reads again the settings it holds of that tenant, and stops listening on dispose. `@spinajs/tenancy-orm`: `TenantStateService.transition`, the provisions and suspensions of `TenantLifecycle`, and the settings writes of `TenantSettingsService` announce the tenant with `tenantChanged(id)` (same effect as before without another bus).

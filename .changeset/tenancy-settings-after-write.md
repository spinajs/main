---
"@spinajs/tenancy": patch
"@spinajs/tenancy-orm": patch
---

`loadTenantSettings()` no longer joins a read that was already running, such as the background refresh of a busy tenant: it starts one of its own after it. The joined read could hold the settings from before a write, and this process then kept them for up to `tenancy.registryCacheMs`. After a write of your own, still invalidate the registry cache first: `(await tenantRegistry()).invalidate(id)`. `TenantSettingsService` of `@spinajs/tenancy-orm` does that, and loads the settings once after a write instead of twice.

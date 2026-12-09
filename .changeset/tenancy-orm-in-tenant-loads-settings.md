---
"@spinajs/tenancy-orm": patch
---

A tenant seeder runs with its tenant's settings loaded, so it can read a configuration path listed in `tenancy.config.overridable` instead of failing with `TenantSettingsUnavailable`; a tenant whose settings cannot be read is not entered.

---
"@spinajs/tenancy-orm": patch
---

`TenantLifecycle.provision()` checks the settings with `checkTenantSettings` before it writes the row: a value the configuration schema refuses at a path `tenancy.config.overridable` lists is refused with `InvalidConfiguration`. Before, such a value was stored and dropped with a warning each time the tenant's settings loaded.

---
"@spinajs/tenancy-orm": patch
---

`TenantLifecycle.provision()` keeps a tenant's settings in their JSON form and refuses a value without one (`NaN`, `Infinity`) or settings over 65,535 bytes of JSON with `InvalidArgument` before it writes the row, as `TenantSettingsService.set()` does. A `Date` in the settings is stored as its ISO string, and a retry with the same input now continues the provisioning instead of being refused as another input.

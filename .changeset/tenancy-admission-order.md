---
"@spinajs/tenancy": patch
---

`forEachTenant()` reads the settings of each tenant right before its turn. It used to take them from the list, which a long run can read minutes earlier: a tenant that changed a setting in the meantime ran with the old value, and the process kept it. This costs one read by id per tenant, cached like every other; a tenant whose record cannot be read counts as failed. `admitTenant()` keeps the settings it read before it asks `TenantAccess`, so a slow access check no longer puts old settings over newer ones.

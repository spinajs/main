---
"@spinajs/tenancy-orm": minor
---

A change of tenant scope inside a transaction on a tenant's connection (schema mode) throws `TenantSwitchDenied`, and `carriesTenantSettings()` answers for a tenant's connection as for its base connection, so a row-mode model with row level security keeps its session settings there.

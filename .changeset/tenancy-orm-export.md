---
"@spinajs/tenancy-orm": minor
---

`TenantLifecycle.export(id, { fs, path })` writes `manifest.json` and one JSON Lines file per tenant model, and calls every `TenantDataPart`; `tenantDataPlan(orm)` reads how the tenant models reference each other; `TenantSystemScope` runs the export with the rights of a system task.

---
"@spinajs/tenancy": minor
---

Ports for the tenant lifecycle: `TenantExportStore` (where an export is written) and `TenantDataPart` (data a package keeps outside the tenant models, exported and purged with the tenant), with `assertDeletingTenant()` and `sweepTenantPart()`.

---
"@spinajs/tenancy-orm": patch
---

Restores what the merges of 2026-12-14 dropped. The package loads again: the lifecycle and the invitation acceptance read tenant models through `TenantModels` instead of the removed `registry.js`. `provision()` waits for its plan and keeps its placement, so a schema-mode tenant gets its schema again. The lifecycle imports `tenantRegistry` and `tenantChanged` it calls. Inside a tenant, a recursive select marked with `Context.scopedBy` is refused again (`NotSupported`) instead of failing on an undefined function. So is a marked select that populates a to-one relation, as the documentation says.

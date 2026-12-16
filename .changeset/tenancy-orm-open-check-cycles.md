---
"@spinajs/tenancy-orm": patch
---

Internal: the schema checks of tenant placement move to their own module, lifecycle/schema-checks.ts, so the tenant open check no longer imports lifecycle/placement.ts and three import cycles through placements.ts are gone. No behaviour change.

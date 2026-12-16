---
"@spinajs/tenancy-orm": patch
---

Internal: the schema checks of tenant placement move to their own module, so `placements.ts` and `lifecycle/placement.ts` no longer import each other in a circle. No behaviour change.

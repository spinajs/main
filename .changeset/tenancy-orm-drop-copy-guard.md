---
"@spinajs/tenancy-orm": patch
---

The package no longer refuses a second copy of itself in one process ("another copy of @spinajs/tenancy-orm is already loaded in this process"). The guard protected the per-copy model registry; tenant declarations now live on the ORM model descriptor, which every copy reads, and DI keeps one class per name. A second copy still fails where it would not work: a `TenantPlacementDriver` or `TenantConnectionRouter` of the other copy is not recognised, and schema mode reports that no placement driver supports the connection.

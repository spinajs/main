---
"@spinajs/tenancy-orm": minor
---

Every process records the lifecycle bridges it was served with in `tenancy_bridges` (migration `TenancyBridges_2026_12_03_00_00_00`) when its ORM starts and whenever a bridge registers, and tries a failed write again. A background write goes only through an Orm the application already resolved; it never boots one. An export or a deletion needs those and the bridges on the tenant's row, and refuses when it cannot read the record, so a tenant created in a process without bridges is no longer deleted without their parts. `delete(id, { leaveBridges })` names a bridge the application no longer has; the audit event records it. `@spinajs/internal-logger` is a new dependency.

Upgrading: `Tenants_2026_12_01_00_00_00` and `TenancyBridges_2026_12_03_00_00_00` run with `migrate-up`; start the application once after it, so that it records its lifecycle bridges, before an operator deletes a tenant from a CLI.

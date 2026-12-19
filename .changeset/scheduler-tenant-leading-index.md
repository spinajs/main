---
"@spinajs/scheduler": patch
---

Migration `Scheduler_2026_12_16_00_00_00` adds the indexes `__scheduler_tenant` (`Tenant`, `Name`) and `__scheduler_run_tenant` (`Tenant`, `Id`). Deleting a tenant's scheduler rows (`deleteScheduleTenantRows`) and listing one tenant's instances or runs no longer scan the whole `__scheduler` and `__scheduler_run` tables. Running the migration a second time, in either direction, changes nothing.

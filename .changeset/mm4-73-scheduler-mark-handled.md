---
"@spinajs/scheduler": minor
---

From the 3.x merge-up (#962): `Scheduler.markHandled(name)` moves a due stored next run past an occurrence the application ran itself at start-up, without a run row, so the loop does not run it again; a per-tenant schedule is refused with `ScheduleTenantRequired`.

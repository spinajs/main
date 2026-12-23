---
"@spinajs/audit-scheduler": patch
---

`audit.scheduler` takes its defaults (`trail`, `actions`, `runs.events`, `runs.schedules`, `runs.exclude`) from the schema and the shipped config file; `actionRules()` and `runRules()` take the typed `AuditSchedulerConfig` section, and `trailOf()` is removed.

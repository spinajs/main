---
"@spinajs/audit-http": patch
---

`audit.http` takes its defaults (`redact`, `includeBody`, `maxBodyBytes`, `trail`, `abortWaitMs`, `rules`) from the schema and the shipped config file, and a rule whose `match` is not `<METHOD or *> <path pattern>`, whose `action` or `trail` is blank, or that sets neither now fails the boot with `InvalidConfiguration` instead of an `AuditConfigError` from the middleware.

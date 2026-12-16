---
"@spinajs/tenancy-orm": minor
---

A lifecycle call refused because of the state of the tenant, or because another operation of it has not finished, now throws `TenantStateConflict`, an `InvalidOperation` exported by `@spinajs/tenancy-orm`. This covers provision, suspend, resume, migrate, export and delete, `TenantDomainService.set`, `TenantSettingsService.set`/`unset` of a deleting or deleted tenant, and `TenantStateService.transition` for a step the machine does not have. Code that catches `InvalidOperation` still catches it.

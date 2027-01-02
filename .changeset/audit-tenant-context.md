---
"@spinajs/audit": minor
---

`AmbientAuditContext` asks the registered `TenantContext` of `@spinajs/principal` for the tenant of each event and no longer reads the `Tenant` key of the request store itself. Nothing changes with `@spinajs/tenancy`. Code that wrote that key by hand registers a `TenantContext` of its own; a subclass of `AmbientAuditContext` has to come from the container, as with `DI.register(MyContext).as(AuditContext)`.

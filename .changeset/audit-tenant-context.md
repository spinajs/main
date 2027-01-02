---
"@spinajs/audit": minor
---

`AmbientAuditContext` takes the tenant of an event from the registered `TenantContext` of `@spinajs/principal` and no longer reads the `Tenant` key of the request store itself. Nothing changes with `@spinajs/tenancy`. Code that wrote that key by hand registers a `TenantContext` of its own; a subclass of `AmbientAuditContext` has to come from the container, as with `DI.register(MyContext).as(AuditContext)`.

---
'@spinajs/tenancy-orm': patch
---

`TenantInsertHook` is registered with `@Injectable(ModelHook, { when })`, and its `when` accepts the tenant models and their subclasses (`tenantModelOf(model) !== undefined`), so a write or a select of another model no longer builds or asks it. Its `appliesTo` override stays, so a subclass registered with `DI.register(MyHook).as(ModelHook)` still runs only for tenant models.

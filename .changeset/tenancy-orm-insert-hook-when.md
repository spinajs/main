---
'@spinajs/tenancy-orm': patch
---

`TenantInsertHook` is registered with `@Injectable(ModelHook, { when })`, and its `when` accepts the tenant models and their subclasses, read from the tenant-model registry only, so a write or a select of another model no longer lists it and an application without tenant models never builds it. Its `appliesTo` override stays, so a subclass registered with `DI.register(MyHook).as(ModelHook)` still runs only for tenant models.

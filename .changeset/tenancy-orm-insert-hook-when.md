---
'@spinajs/tenancy-orm': minor
---

`TenantInsertHook` is registered with `@Injectable(ModelHook, { when })`, and its `when` accepts the tenant models and their subclasses (`tenantModelOf(model) !== undefined`), so a write or a select of another model no longer builds or asks it. It no longer overrides `appliesTo`, which now answers true for every model as `ModelHook`'s does. A subclass registered with `DI.register(MyHook).as(ModelHook)` does not inherit the condition: register it with the same `when`, or it is asked for the inserts of every model (the inherited `beforeInsert` still leaves other models alone).

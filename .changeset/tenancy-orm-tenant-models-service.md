---
"@spinajs/tenancy-orm": minor
---

Tenant models are declared on the ORM model descriptor and read through the new `TenantModels` service; the package keeps no process-wide registry. `@Tenant()` and `registerTenantModel()` write `IModelDescriptor.Tenant`, and `DI.resolve(TenantModels)` answers `Any`, `has(model)`, `isolationOf(model)`, `of(model)`, `ofTable(table)`, `all()` and `rlsModels()`. `tenantModelOf()`, `tenantModelOfTable()`, `tenantModels()` and `isolationOfModel()` still work and call the service. To replace the declarations in a test, register a subclass: `DI.register(MyTenantModels).as(TenantModels)`.

Behaviour changes:

- `registerTenantModel(Model)` throws `InvalidOperation` once the Orm has registered `Model`: call it before the application boots, like a decorator. `@Tenant()` applied to such a model after the boot (`Tenant(options)(Model)`) throws `InvalidOperation` too, unless it repeats the model's declaration. `unregisterTenantModel()` is removed.
- `@Tenant()` no longer checks the shape of its options at run time; TypeScript types them. It still refuses a `column` that is no identifier, `rls` with `isolation: 'schema'`, `column: false` in row mode, and a second declaration with other options.
- The defaults of `tenancy.orm` (`isolation`, `column`, `rls`) are read when a model is asked for, so a tenant model's entry can be read only once the application's Configuration is resolved.
- Before the Orm resolves, `all()` already lists the subclasses of a declared class that map a table, as it does after the boot.
- The `./authz` entry has authz-orm rebuild its entries on the DI event `TENANT_MODEL_DECLARED`.

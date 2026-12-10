---
"@spinajs/tenancy-orm": minor
---

Tenant models are declared on the ORM model descriptor and read through the new `TenantModels` service; the package keeps no process-wide registry. `@Tenant()` and `registerTenantModel()` write `IModelDescriptor.Tenant`, and `DI.resolve(TenantModels)` answers `Any`, `has(model)`, `isolationOf(model)`, `of(model)`, `ofTable(table)`, `all()` and `rlsModels()`. `tenantModelOf()`, `tenantModelOfTable()`, `tenantModels()` and `isolationOfModel()` still work and call the service. To replace the declarations in a test, register a subclass: `DI.register(MyTenantModels).as(TenantModels)`.

Behaviour changes:

- A tenant declaration made after the application booted throws `InvalidOperation`, through `@Tenant()` (`Tenant(options)(Model)`) and through `registerTenantModel()`, whether or not the Orm lists the class, unless it repeats the class's own declaration with the same options. A declared class that maps a table but is not listed by the Orm (a subclass of a model without an `@Model()` of its own, whose statements run as that model) makes `Any`, `ofTable()`, `all()` and `rlsModels()` throw `InvalidOperation` once the Orm resolved, and with them every statement and every change of tenant scope; the message names the class and the fix: give it its own `@Model()`, or declare the listed model. A second tenant model with the name of a declared one is refused with `InvalidOperation` when it maps another table at the moment it is declared, because two tenant models of one name cannot be told apart. With `@Tenant()` below `@Model()` that table is the inherited one, so on a tenant model that extends another model put `@Tenant()` above `@Model()` when its module may be loaded twice (from `src` and from `lib`). `unregisterTenantModel()` is removed.
- `@Tenant()` no longer checks the shape of its options at run time; TypeScript types them. It still refuses a `column` that is no identifier, `rls` with `isolation: 'schema'`, `column: false` in row mode, and a second declaration with other options.
- The defaults of `tenancy.orm` (`isolation`, `column`, `rls`) are read when a model is asked for, so a tenant model's entry can be read only once the application's Configuration is resolved.
- Before the Orm resolves, `all()` already lists the subclasses of a declared class that map a table, as it does after the boot.
- The `./authz` entry has authz-orm rebuild its entries on the DI event `TENANT_MODEL_DECLARED`.

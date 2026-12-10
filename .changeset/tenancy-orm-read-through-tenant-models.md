---
"@spinajs/tenancy-orm": minor
---

The read functions of the tenant-model registry are removed; `TenantModels` is the public read API. Resolve it from the container and call the method that replaces each function:

| Removed | Use |
| --- | --- |
| `tenantModelOf(Model)` | `DI.resolve(TenantModels).of(Model)` |
| `tenantModelOfTable('invoice')` | `DI.resolve(TenantModels).ofTable('invoice')?.entry` |
| `tenantModels()` | `DI.resolve(TenantModels).all()` |
| `isolationOfModel(Model)` | `DI.resolve(TenantModels).isolationOf(Model)` |

The types `TenantIsolation`, `TenantModelEntry` and `TenantModelOptions` are exported as before. The package's own middlewares, hooks and router resolve the service themselves, so an application that registers its own `TenantModels` subclass before the service is first resolved changes what all of them see.

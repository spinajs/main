---
"@spinajs/orm": minor
"@spinajs/cache-orm": patch
"@spinajs/tenancy-orm": patch
---

`DeclaredModels` is the base class of a service that knows the models marked with a decorator of its package: it finds the declaration of a class or of its nearest marked ancestor, indexes the models of the Orm and refuses a marked class that the Orm does not list. `CacheableModels` and `TenantModels` extend it.

In a child container with singletons of its own (`isolateSingletons: true`), `TenantModels` now reads the Orm of that container. `Any`, `ofTable()`, `all()` and `rlsModels()` throw `InvalidOperation` there for a declared class which that Orm does not list, as they do in the root container. A class declared after the index was built is checked as well.

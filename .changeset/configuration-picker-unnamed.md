---
"@spinajs/configuration": patch
---

`@AutoinjectNamedService` and `resolveNamedService` with a picker as `default` throw `InvalidOption` when the path is unset and a registration has no name: a value, or a factory written as `DI.register(() => new Store()).as(Type)`. The picker sees names only, so it used to choose another registration without a word. This concerns `throttle.service`, `authn.throttle.service` and `tenancy.access`: an application with `DI.register(() => new OurAccess()).as(TenantAccess)` and no `tenancy.access` ran on `PrincipalAttributeTenantAccess` and now does not start. Register a class or a named function, or set the path.

---
'@spinajs/tenancy': patch
---

`@spinajs/tenancy/fs`: the boot check of the providers the framework uses outside a tenant knows a temporary file system by its class: a subclass of `fsTemp` registered under a service name of its own, on a tenant provider or on a provider on top of one, fails the boot as `fsTemp` does. Its cleanup runs with no tenant scope and would otherwise fail at run time with `TenantRequired`.

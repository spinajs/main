---
'@spinajs/tenancy': patch
---

`@spinajs/tenancy/fs`: `fsTenant.ReadOnly` answers for the provider the current tenant's files are on. Inside a tenant scope it is the dedicated provider's `ReadOnly` when the tenant has one (`true` when that name is not published), else the backend's; outside a tenant scope, the backend's. A tenant whose dedicated provider is read-only could write to it through the tenant provider (an `unzip` extracted into it), and a tenant with a writable dedicated provider under a read-only backend had its writes refused. The getter makes no disk call and never throws.

---
'@spinajs/tenancy': patch
---

`TenantFsGuard` is registered with a `when` on the file action instead of an `isEnabled` method: it is in the middleware list of an action only while a tenant provider is published or when the action touches a tenant provider. The guard refuses the same actions as before. It no longer has an `isEnabled` method.

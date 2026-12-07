---
'@spinajs/tenancy': minor
---

`TenantFsGuard` is registered with a `when` on the file action instead of an `isEnabled` method: it is in the middleware list of an action only while a tenant provider is published or when the action touches a tenant provider. The guard refuses the same actions as before. Its public `isEnabled` method is removed, with no replacement: the registration decides whether the guard runs. A subclass of `TenantFsGuard` registered with `@Injectable(FsMiddleware)` no longer inherits that condition and runs for every action unless it passes its own `when`.

---
'@spinajs/tenancy': patch
---

`@spinajs/tenancy/fs`: a local provider that holds no tenant's files (not a tenant provider, not on one, not a holder of tenants' files nor on one) cannot reach into a holder's directory. At boot, such a provider whose directory is a holder's directory or lies inside one fails with `InvalidOption`; one above it boots. Inside a tenant scope, `TenantFsGuard` refuses with `InvalidOperation` a path of such a provider that lies in a holder's directory (compared by directory identity, so a link, a `..` climb or a path that does not exist yet does not get around it), and anything more than `list` or `stat` of a folder that holds one. Outside a tenant scope nothing changes; an action with no target on such a provider makes no local file system call for this check.

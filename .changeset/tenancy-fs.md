---
'@spinajs/tenancy': minor
---

`@spinajs/tenancy/fs`: `fsTenant`, a file provider that keeps each tenant's files under `prefix` (default `tenants/${tenant}/`) of the provider its `provider` option names, or on a provider of the tenant's own (`dedicated`). Middlewares see the application's paths; an action outside a tenant scope, or across all tenants, throws `TenantRequired`; no path, absolute path or symbolic link reaches another tenant's files; inside a tenant the backend, a dedicated provider and any other provider that sits on one of them are refused. A tenant provider (or a provider on top of one) that `@spinajs/authz-fs` guards, or that `@spinajs/upload`, email templates, log targets or a temporary file system name, fails the boot with `InvalidOption`. `@spinajs/fs` is an optional peer.

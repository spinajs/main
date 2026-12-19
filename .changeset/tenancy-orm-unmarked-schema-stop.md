---
"@spinajs/tenancy-orm": patch
---

A deletion that finds the tenant's schema without a tenant mark stops with `TenantDeletionStopped` at step `schema` (`objects`: the connections), and its `failed` event carries `data.stopped`, like the other schema stops. Before, it failed with a plain `InvalidOperation` and the event had no `data.stopped`. `TenantProvisioner.drop()` answers `{ status: 'unmarked', relations }` for such a schema instead of throwing; nothing is dropped either way. A caller of `drop()` that relied on the throw must handle the new status.

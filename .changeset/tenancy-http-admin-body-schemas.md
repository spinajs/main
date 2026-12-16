---
"@spinajs/tenancy-http": patch
---

The `TenantsAdmin` routes check every body against a `@Schema` class (`CreateTenantBody`, `SuspendTenantBody`, `ExportTenantBody`, `DeleteTenantBody`, `SetTenantDomainsBody`, `SetTenantSettingBody`, `AddTenantMemberBody`, exported by `@spinajs/tenancy-http/admin`) and answer 400 to a body that does not match. Stricter than before: a field the schema does not name, a `keepExport` that is not a boolean and a `PUT /tenants/:tenant/domains` without `domains` are refused. `TenantAdminService` takes these types instead of `unknown`.

---
"@spinajs/tenancy-orm": minor
---

`@spinajs/tenancy-orm/authz`: every row-mode `@Tenant` model that is an `@AccessResource` gets the parent `tenant` on its tenant column, in every process that imports the entry (a parent source of authz-orm), so a role held at `tenant:<id>` reaches the tenant's rows. A schema-mode `@AccessResource` model is refused at the authz domain boot (`TenantResourceCheck`) and when its entry is first read. The derived parent is NOT NULL, so `authz.rbac.setsWithin` refuses a set at a tenant row that has no tenant link. Rows written before need `authz:ancestors-rebuild <type> --all-tenants <reason>`.

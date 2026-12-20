---
"@spinajs/tenancy-orm": patch
"@spinajs/authz-orm": patch
---

`@spinajs/tenancy-orm/authz` logs one warning at the authz boot when `authz.admin.backend` is not `DbAuthzAdminBackend`: with any other backend a tenant deletion leaves the grants of a row written after `part:authz` and deleted by its `rows:` step to authz-orm's delete observer, which forgets them only after the commit, best effort. `@spinajs/authz-orm` exports `forgetsInDeleteTransaction()`, the condition its delete observer already used.

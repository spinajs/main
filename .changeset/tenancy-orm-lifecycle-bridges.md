---
"@spinajs/tenancy-orm": minor
---

A tenant's deletion purges its teams (`@spinajs/tenancy-orm/teams`, `TenantTeamsPart`) and what authz holds at `tenant:<id>` and at every resource of the tenant (`@spinajs/tenancy-orm/authz`, `TenantAuthzPart`); with the authz bridge the lifecycle reads and writes as SYSTEM. The authz part sends `scope.forget` as SYSTEM, so an application declares `authz:scope.forget` for `tenant` and its resource types. New subpath `@spinajs/tenancy-orm/audit`: lifecycle events go to the audit trail (`@spinajs/audit` an optional peer).

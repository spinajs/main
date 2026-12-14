---
"@spinajs/tenancy-orm": minor
---

`@spinajs/tenancy-orm/teams`: an invitation accepted outside a tenant scope is found by its token hash across tenants and accepted inside its own tenant when the registry says that tenant is active (`TenantInvitationAcceptance`); otherwise it is refused as unknown.

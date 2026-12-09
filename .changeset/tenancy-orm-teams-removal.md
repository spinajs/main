---
"@spinajs/tenancy-orm": minor
---

`@spinajs/tenancy-orm/teams`: `removeTenantMember(actor, member)` takes a principal out of the current tenant: every assignment it holds at the tenant, its teams and its groups, and every group set it was added to, in one batch, after `tenant:members.remove` was checked and the admin guard judged its tenant roles as the actor; the owner of a team is refused until the ownership is transferred. `purgeTenantTeams()` purges every team of the current tenant, for the tenant's deletion.

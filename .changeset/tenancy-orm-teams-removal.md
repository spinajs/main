---
"@spinajs/tenancy-orm": minor
---

`@spinajs/tenancy-orm/teams`: `removeTenantMember(actor, member)` takes a principal out of the current tenant: every assignment it holds at the tenant, its teams and its groups, and every group set it was added to, after `tenant:members.remove` was checked: its tenant roles in a batch run as the actor (the admin guard keeps ranks and the last `tenant.owner`), then its team and group roles as `SYSTEM`; the owner of a team is refused until the ownership is transferred (or the deleted team restored or purged). `purgeTenantTeams()` purges every team of the current tenant, for the tenant's deletion.

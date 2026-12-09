---
"@spinajs/tenancy-orm": minor
---

`@spinajs/tenancy-orm/teams`: joining a team or a group of a tenant grants `tenant.member` at the tenant when the principal does not hold it. Bringing someone new in needs `team:members.admit` at the team, held by `team.admin` and `tenant.admin`; for an invitation its creator is checked when it is accepted. Inside a tenant, a grant at a team or a group written straight through `AuthzAdmin` to a principal that holds no tenant role is refused (`hook:not_a_tenant_member`); `@spinajs/hooks` is a new optional peer.

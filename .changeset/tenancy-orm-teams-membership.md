---
"@spinajs/tenancy-orm": minor
---

`@spinajs/tenancy-orm/teams`: joining a team or a group of a tenant grants `tenant.member` at the tenant when the principal does not hold it. Bringing someone new in needs `team:members.admit` at the team, held by `team.admin` and `tenant.admin`; for an invitation its creator is checked when it is accepted.

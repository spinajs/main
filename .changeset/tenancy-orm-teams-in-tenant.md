---
"@spinajs/tenancy-orm": minor
---

`@spinajs/tenancy-orm/teams`: with `teams.tenancy: true`, teams, groups and invitations live inside one tenant. A slug is unique per tenant, a root team hangs under its tenant and is created with `team:create` at the tenant (`tenant.admin` holds it), and a team cannot move to another tenant. The migration `TeamsTenancy_2026_12_01_00_00_00` adds the tenant column to the four team tables; on sqlite it refuses a `teams` table with a column, index or trigger the app added, since its rebuild would drop them.

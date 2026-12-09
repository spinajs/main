---
"@spinajs/teams-http": minor
---

`@spinajs/teams-http/tenancy`: importing it marks `POST /invitations/accept` `@NoTenant()` (optional peer `@spinajs/tenancy-http`), so someone who is in no tenant yet can accept an invitation of one.

---
"@spinajs/teams-http": minor
---

`@spinajs/teams-http`: `POST /teams` checks `team:create` for a root team at the root scope of `@spinajs/teams` (`TeamRootScope.root()`): `$global` as before, or the request's tenant with `@spinajs/tenancy-orm/teams`.

---
'@spinajs/authn': major
'@spinajs/authn-http': major
---

`Session.roleCeiling` gives the role of a role switch as the ceiling of the session's principal.

- Removed from `@spinajs/authn`: `activeRoleCeiling(session)` (read `session.roleCeiling`), `ACTIVE_ROLE_KEY` (use `SessionKeys.ActiveRole.name`), `IMPERSONATION_BLOCK` (use `SessionKeys.Impersonation.name`) and the type `ImpersonationConfig`.
- Removed from `@spinajs/authn-http`: the re-export of `ACTIVE_ROLE_KEY`.
- A subclass of `AuthnImpersonationService` reads `RequirePassword`, `RequireMfa`, `MaxMinutes` and `ClockSkewSeconds` instead of `Settings`. The configuration keys and the stored session data are the same.

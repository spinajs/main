---
"@spinajs/authz-rbac": major
"@spinajs/authz-testing": minor
---

`DefaultAdminGuard` refuses (`escalation`) to revoke, shorten or re-tag a `$global` assignment of a role on no ladder unless the actor holds every permission of the role, as a grant already needs. Ending someone's membership in a set that holds such a role, or that lies in a set that does, counts too, unless the actor is a member of the set that holds it. Before, any holder of `authz:assignments.manage` could take an app's top role from an account and then ban or delete it.

Unchanged: roles on a ladder (rank decides), roles below `$global`, the actor's own roles, expired rows, share links, and `SYSTEM`, so the CLI too.

Migration: an administrator who revokes roles at `$global` must hold their permissions, without conditions; to take away users' `user` role that is `user:read`, `user:update` and `user.metadata:*`. An actor that may only remove, such as an offboarding clerk, should have your code check its right and then revoke as `SYSTEM`. `authz.admin.guard.preventEscalation: false` turns off this check and every other escalation check.

The B26 fixture of `@spinajs/authz-testing` has the refusal as a new case, and its "a holder that is not the last may lose it" case now revokes as a holder.

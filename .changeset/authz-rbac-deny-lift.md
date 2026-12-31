---
"@spinajs/authz-rbac": major
---

`DefaultAdminGuard` refuses (`escalation`) to revoke or shorten a `$global` assignment of a deny role unless the actor holds the permissions it denies. Before, an account with `authz:assignments.manage` could lift a deny on itself. Granting a deny, prolonging it and granting it again until later are unchanged, and so are denies below `$global`, leaving a set that holds one, and `SYSTEM`.

Migration: whoever lifts a `$global` deny must hold what it denies, without conditions. A moderator who mutes and unmutes accounts with a deny role on `comment:create` needs `comment:create` itself, at `$global`; without it the moderator can still mute, but not unmute. Otherwise check the right in your code and revoke as `SYSTEM`. `authz.admin.guard.preventEscalation: false` turns off this check and every other escalation check.

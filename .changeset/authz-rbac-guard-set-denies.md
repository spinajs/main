---
"@spinajs/authz-rbac": minor
---

The admin guard refuses a grant, or a later expiry, that makes the actor or the last holder of `authz.admin.guard.privilegedPermission` a member of a set that holds a deny of it, as it already refuses `set.addMember`. A deny given to a set counts for the members the model counts: also those of sets nested in it and those of a wildcard row. The codes are the same: `self_lockout` and `last_holder`.

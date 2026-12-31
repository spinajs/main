---
"@spinajs/authz-rbac": patch
---

A nested set applies only while its role is a set role that can be assigned at the scope of the set, itself or through a role that extends it, as it is for a direct member. After `authz.rbac.roles` retires a set role, checks, lists and `RbacService.subjectKeysOf` leave the set out at once; `authz:membership-rebuild` still rewrites the stored rows.

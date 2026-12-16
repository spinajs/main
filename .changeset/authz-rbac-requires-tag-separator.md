---
"@spinajs/authz-rbac": patch
---

A role grant whose `requiresTag` holds a comma is now refused when the roles load, by the `authz.rbac` configuration schema and by the model compile for roles from any role store, with an error naming the role and the tag. Assignment tags are stored comma-separated and can never hold a comma, so such a grant never passed a check, and building the row level security policy for its permission failed later with an unclear error that named no role.

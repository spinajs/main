---
"@spinajs/authz-rbac": minor
---

The `rbac.assignment` term of a row level security policy is built with the query builder (`RbacAssignmentTerm.applyRls`) and shares the expiry test with the list form, so a policy and a list can no longer drift apart. `RbacAssignmentTerm.renderSql` and `rbacAssignmentSql` are gone. Sub-queries of the policy use the `authz_s`, `authz_g` and `authz_a` aliases, so a table named `s`, `g` or `a` no longer reads the sub-query's columns as its own.

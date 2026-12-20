---
"@spinajs/authz-rbac": minor
"@spinajs/users": patch
"@spinajs/teams": patch
"@spinajs/tenancy-orm": patch
---

New `AssignmentStore.rolesAt(subject, scope, at)`: the roles a principal holds at exactly `scope` on assignments of its own, live at `at`, each once; subject sets and other scopes do not count, and scopes are compared by `resourceKey`, as the check compares them. It is a concrete method over `forSubjects`, so existing stores keep compiling. `@spinajs/users`, `@spinajs/teams` (including accepting an invitation) and `@spinajs/tenancy-orm` read a subject's own roles at a scope through it instead of their own copies; their answers are unchanged for the shipped stores.

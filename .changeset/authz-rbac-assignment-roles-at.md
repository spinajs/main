---
"@spinajs/authz-rbac": minor
"@spinajs/users": patch
"@spinajs/teams": patch
"@spinajs/tenancy-orm": patch
---

New `AssignmentStore.rolesAt(subject, scope, at)`: the roles a principal holds at exactly `scope` on assignments of its own, live at `at`, each once; subject sets and other scopes do not count, and an empty scope id counts as none. It is a concrete method over `forSubjects`, so existing stores keep compiling. `@spinajs/users`, `@spinajs/teams` and `@spinajs/tenancy-orm` read a subject's own roles at a scope through it instead of their own copies; their answers are unchanged.

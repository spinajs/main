---
"@spinajs/authz-orm": patch
"@spinajs/authz-rbac": patch
---

On PostgreSQL an id with a NUL character is an unknown one, as on the other databases. PostgreSQL refuses such text even in a comparison, so `can()`, `assert()` and `ancestors()` on a resource with such an id ended in a `DataException` instead of a denial. Now `can()` answers `false` and `assert()` throws `AccessDenied`.

The same holds for the role assignments, permission rules and role links of `@spinajs/authz-rbac`: their `AuthzAdmin` lists by such a scope, subject or role are empty, and a command on such an assignment, rule or link id answers `not_found`. Other admin lists and stores, among them those of `@spinajs/authz-rebac` and `@spinajs/authz-abac`, and the conditions of your own queries are not changed: a statement that binds such a text still fails.

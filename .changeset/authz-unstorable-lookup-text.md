---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
"@spinajs/authz-orm": patch
"@spinajs/authz-rbac": patch
---

On PostgreSQL an id with a NUL character is an unknown one, as on the other databases. PostgreSQL refuses such text even in a comparison, so `can()`, `assert()` and `ancestors()` on a resource with such an id ended in a `DataException` instead of a denial, and so did an `AuthzAdmin` list by such a scope, subject or role, and a command on such an assignment, rule or link id. Now `can()` answers `false`, `assert()` throws `AccessDenied`, the list is empty and the command answers `not_found`.

The new `OrmDriver.storesText(text)` says whether a text column of the database can hold a text. It is `true` unless the driver overrides it; the PostgreSQL driver, and PGlite with it, answers `false` for a text with a NUL character. Conditions of your own queries are not changed: a statement that binds such a text still fails.

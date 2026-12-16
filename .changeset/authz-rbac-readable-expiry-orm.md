---
"@spinajs/authz-rbac": patch
---

The stores' live filter and the list and row level security terms read an unreadable `expires_at` through the ORM's `whereReadableDatetime()` instead of SQL written per database engine; what each path answers is unchanged.

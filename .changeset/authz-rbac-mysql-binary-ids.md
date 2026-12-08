---
"@spinajs/authz-rbac": patch
---

Behaviour change for 3.x applications on MySQL: an application whose stored ids use another case than the ids it checks with loses those grants after the upgrade. On MySQL, the id columns of the RBAC tables (assignment subjects and scopes, set memberships, rule ids and scopes, link scopes) are compared byte for byte (a migration sets `utf8mb4_0900_bin`, or `utf8mb4_bin` where the server has no `utf8mb4_0900_bin`). Before, a principal or scope id that differed from another only by case or accents read the other's assignments, memberships and rules, and a rule put or delete by id reached its case variant. The migration copies a table once per id column (writes wait meanwhile). If two rows would become one, it stops before changing anything and lists them (only on a server without `utf8mb4_0900_bin`, for ids that differ by trailing blanks); `down` stops the same way once ids that differ only by case or accents both exist.

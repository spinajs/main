---
"@spinajs/authz-orm": patch
---

Behaviour change for 3.x applications on MySQL: an application whose stored ids use another case than the ids it checks with loses those grants after the upgrade. On MySQL, `authz_resource_ancestor.resource_id` and `ancestor_id` are compared byte for byte (a migration sets `utf8mb4_0900_bin`, or `utf8mb4_bin` where the server has no `utf8mb4_0900_bin`). Before, a resource whose id differed from another's only by case or accents could not have its own ancestor rows, and row level security and lists gave it the other's ancestors. Run `authz:ancestors-rebuild` once after the upgrade. The migration copies the table once per id column (writes wait meanwhile). If two rows would become one, it stops before changing anything and lists them.

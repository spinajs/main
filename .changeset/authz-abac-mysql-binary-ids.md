---
"@spinajs/authz-abac": patch
---

Behaviour change for 3.x applications on MySQL: an application whose stored ids use another case than the ids it checks with loses those grants after the upgrade. On MySQL, `authz_policy.id` and `scope_id` are compared byte for byte (a migration sets `utf8mb4_0900_bin`, or `utf8mb4_bin` where the server has no `utf8mb4_0900_bin`); before, `put` and `delete` of a policy id reached the row of another case. If two policy ids would become one, the migration stops before changing anything and lists them; the docs give the query that lists them.

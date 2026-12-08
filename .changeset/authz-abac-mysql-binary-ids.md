---
"@spinajs/authz-abac": patch
---

Behaviour change for 3.x applications on MySQL: `put`, `delete` and the read of a policy by id no longer reach a row whose id differs only by case or accents. On MySQL, `authz_policy.id` and `scope_id` are compared byte for byte (a migration sets `utf8mb4_0900_bin`, or `utf8mb4_bin` where the server has no `utf8mb4_0900_bin`); decisions are unchanged, the model compares policies in memory. If two policy ids would become one, the migration stops before changing anything and lists them; the docs give the query that lists them.

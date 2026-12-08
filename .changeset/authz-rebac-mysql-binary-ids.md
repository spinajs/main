---
"@spinajs/authz-rebac": patch
---

Behaviour change for 3.x applications on MySQL: an application whose stored ids use another case than the ids it checks with loses those grants after the upgrade. On MySQL, `authz_rebac_tuple`'s id columns are compared byte for byte (a migration sets `utf8mb4_0900_bin`, or `utf8mb4_bin` where the server has no `utf8mb4_0900_bin`). Before, ids that differed only by case or accents (`doc:abc`, `doc:ABC`, `doc:ábc`) shared every tuple on every read, and a forget removed the variants' tuples too. The migration copies the table once per id column (writes wait meanwhile).

---
"@spinajs/orm": patch
---

`CreatePolicyQueryBuilder.toDB()` throws `InvalidArgument` for `withCheck()` on a `SELECT` or `DELETE` policy and for where conditions on an `INSERT` policy. PostgreSQL refused both only when the statement ran.

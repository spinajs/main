---
"@spinajs/orm-postgres": patch
---

Internal: the pooled-client path of `PostgresOrmDriver._executeOnDbOnce` moves into a private helper, so the method is within the lint complexity limit. No behaviour change.

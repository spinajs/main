---
"@spinajs/audit-orm": patch
"@spinajs/orm-history": patch
---

Retention, sealing, shipping, erasure and `audit-verify` walk the connections of `db.Connections` only, and so does the coverage move of `@spinajs/orm-history` before a retention run. A connection added at run time with `Orm.addConnection()` reaches the trail tables of a boot connection and is left out, so no sweep runs twice on one table or opens a tenant connection's pool. Applications that add no connection at run time see no change.

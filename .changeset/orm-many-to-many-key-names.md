---
"@spinajs/orm": patch
---

A query's `populate()` and `whereExist()` with a callback join the target of a `@HasManyToMany` on the target's own key (`targetModelPKey`, its primary key by default). They used the column name of the owner's key, so models with `Id` on one side and `TagId` on the other failed or matched wrong rows.

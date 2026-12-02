---
"@spinajs/orm": patch
---

Populated belongs-to and many-to-many relations are filled again on SQL Server, and on any connection with another `AliasSeparator` than `$`. `BelongsToRelationResultTransformMiddleware` nested the joined columns only when their alias started with `$`, while the aliases are built with the connection's separator (`#` on SQL Server). So `item.Owner.Value` came back empty, and a many-to-many list held entries with empty fields. Its constructor now takes the separator (optional, default `$`), and the ORM passes the joined connection's. Connections with the default `$` behave as before.

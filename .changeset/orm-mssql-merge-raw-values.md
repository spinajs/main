---
"@spinajs/orm-mssql": patch
---

An upsert whose row holds a `RawQuery` value writes it as SQL in the `MERGE` source (`SELECT <sql> AS [col]`) and in `UPDATE SET [col] = <sql>`, with its bindings in place, as the `VALUES` list does. Before, the object itself was bound there.

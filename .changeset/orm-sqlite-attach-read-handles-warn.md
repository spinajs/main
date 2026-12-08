---
"@spinajs/orm-sqlite": patch
---

A connection whose `Database` names a database other than `main` logs a warning at connect while it has read handles open (`Pool.Max` above 1 on a file database): the read handles never see an `ATTACH` run on the writer, so its selects outside a transaction fail with "no such table". The warning names the fix, `Pool.Max: 1`.

---
"@spinajs/orm-sqlite": patch
---

With a read pool, `tableInfo()`, `tableIndexes()` and `tableForeignKeys()` see the indexes and foreign keys of the last schema change. The first read on each read handle could miss them, so a unique column was not `Unique` and a text key looked like an auto-increment key.

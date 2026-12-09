---
"@spinajs/orm": patch
---

A self relation that is populated and also joined (`Folder.query().populate('Parent').leftJoin('Parent')`) declared `$Folder$` twice, once for the query the populate names after its model and once for the join, so the statement failed on every database. The populate now names the query `$Folder_1$` (then `_2`, ...) when a join of the query already uses `$Folder$` in any letter case. An alias set with `setAlias()` is kept as given.

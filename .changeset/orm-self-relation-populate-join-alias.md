---
"@spinajs/orm": patch
---

A self relation that is populated and also joined (`Folder.query().populate('Parent').leftJoin('Parent')`) declared `$Folder$` twice, once for the query the populate names after its model and once for the join, so the statement failed on every database. The populate now names the query `$Folder_1$` (then `_2`, ...) when a join of the query already uses `$Folder$` in any letter case. A belongs-to relation named like its model (`SjOwner.query().populate('SjOwner')`) joined as `$SjOwner$` under a query of the same name and was refused with `InvalidArgument`; the query steps aside from it the same way. An alias set with `setAlias()` is kept as given.

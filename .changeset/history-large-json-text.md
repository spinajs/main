---
'@spinajs/orm-history': patch
'@spinajs/replay': patch
---

An update of a tracked row works for a JSON column of any size on SQLite and SQL Server, where the column arrives as text, and the comparison of the old and the new text takes time in proportion to their length. `sameImage()` of `@spinajs/replay` compares such texts by value too, whatever their size.

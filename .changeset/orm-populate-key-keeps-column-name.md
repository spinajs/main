---
"@spinajs/orm": patch
---

A belongs-to populate keeps the column names the database returns: `BelongsToRelationResultTransformMiddleware` strips the alias separator only from the wrapped relation segments of a key (`$Owner$.$Account$.Name`), so a joined column `a$b` stays `a$b` (it came back as `ab`), and an own column that starts with the separator (`$weird`) stays a top-level `$weird` (it was renamed `weird`). The same holds for `#` on SQL Server.

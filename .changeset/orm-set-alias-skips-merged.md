---
"@spinajs/orm": patch
---

`setAlias()` on a select leaves a merged column on its own alias: the columns a belongs-to populate merged in under the relation's alias keep it. Every column was re-stamped, so `clone().setAlias('k')` of a populated query that had run `toDB()` failed with `no such column: k.Name`. A merged column without an alias, or on the query's previous alias, follows the new one as before.

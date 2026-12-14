---
'@spinajs/orm': patch
---

`dehydrate()` and `toJSON()` of a model whose table was missing when the Orm read it hand back every column a read row hydrated, not only the declared ones.

---
"@spinajs/orm": major
---

`update()`, `archive()` and `save()` of a loaded model whose key value is `null` or `undefined` throw `OrmException: update of <Model> needs its primary key value (<columns>)` before any query. They used to send `UPDATE … WHERE <pk> IS NULL`, which matches no row, and resolve as a success, so the write was lost silently (also through `SingleRelation.set()`). `0` and `''` are keys; a model with nothing changed still resolves without a query, `destroy()` still resolves `undefined`, and `save()` of a new model still inserts.

Major, as #1359 and #1395: a call that resolved now throws. See `docs/upgrading/4.0.md`, "`update()` of a model without its key throws".

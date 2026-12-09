---
"@spinajs/orm": patch
---

`ModelBase.pendingColumns()` (the changed columns an instance `update()` writes, key and version column excluded) is `protected` instead of `private`, so a model base class can keep columns out of the row write; `@spinajs/intl-orm`'s `Translatable` uses it for its translated columns.

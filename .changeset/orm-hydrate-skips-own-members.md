---
"@spinajs/orm": patch
---

`hydrate()` (and so `new Model(data)`, `Model.create(data)`, `update(data)` and the orm-http body-to-model arguments) no longer writes a key that names a member of the model: a method, an accessor other than a setter the model class declares (`PrimaryKeyValue`, `IsDirty`, `Container`), `constructor`, `__proto__`, or an existing property whose name starts with `_` (`__snapshot__`, `_container`). Such a key from a request body used to replace the change-tracking snapshot, re-key a loaded model so its next `UPDATE` hit another row, replace a method with a string, or make `hydrate()` throw a `TypeError`; it is now skipped silently. Columns, relations, joined columns and `selectCondition()` aliases land as before.

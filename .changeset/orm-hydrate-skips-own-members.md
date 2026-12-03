---
"@spinajs/orm": major
---

`hydrate()` (and so `new Model(data)`, `Model.create(data)`, `getOrCreate()`, `getOrNew()`, `update(data)` and the orm-http body-to-model arguments) no longer writes a key that names a member of the model: a method, an accessor other than a setter the model class declares (`PrimaryKeyValue`, `IsDirty`, `Container`), `constructor`, `__proto__`, an existing property whose name starts with `_` (`__snapshot__`, `_container`), or an own property a package put on the instance that is not enumerable, is an accessor or holds a function (authz-orm's `dehydrate()` override). Such a key from a request body used to replace the change-tracking snapshot, re-key a loaded model so its next `UPDATE` hit another row, replace a method with a string, or make `hydrate()` throw a `TypeError`; it is now skipped silently. Columns, relations, joined columns and `selectCondition()` aliases land as before.

Breaking: `new Model({ PrimaryKeyValue: [...] })` no longer sets the key (assign `model.PrimaryKeyValue` after construction), and an application's own property whose name starts with `_` is no longer filled by `hydrate()`. See `docs/upgrading/4.0.md`.

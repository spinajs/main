---
"@spinajs/orm": major
"@spinajs/users": major
---

The functions that only call one model method, and the underscore forms of `@spinajs/orm` and `@spinajs/users`, are removed. Migration:

- `getEntity(id, User)` and `_getEntity(id, User)()` become `User.get(id)`; for a model instead of an id, use the model itself or `model.fresh()`.
- `updateModel(m, data)` and `_update(data)(m)` become `m.update(data)`, `insertOrUpdateModel(m)` and `_insertOrUpdate()(m)` become `m.insertOrUpdate()`. The functions returned the model; the methods return the result with `RowsAffected`.
- `deleteModel(m)` and `_delete()(m)` become `m.destroy()`. It does not throw `NoRowsAffected` when the row is already gone, and it does nothing and returns `undefined` for a model without a key. Where that matters, check `(await m.destroy())?.RowsAffected`.
- `_insert()(m)` becomes `insertModel(m)`, which stays.
- `_user(id)()` becomes `getUser(id)`, and `_get_users_by_role(roles)()` becomes `getUsersByRole(roles)`.
- The other actions take the user first: `_user_update(data)(u)` becomes `updateUser(u, data)`, `_user_email(template, model)(u)` becomes `sendUserEmail(u, template, model)`, `_get_user_meta(key)(u)` becomes `getUserMeta(u, key)`, `_set_user_meta(meta, value)(u)` becomes `setUserMeta(u, meta, value)`.
- `_user_ev(Event, arg)(u)` becomes `ev(new Event(u, arg))` of `@spinajs/queue`. It returned the user; `ev()` does not, so return the user yourself.

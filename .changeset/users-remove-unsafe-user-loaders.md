---
'@spinajs/users': major
---

Breaking: `getUserUnsafe()`, its thunk form `_user_unsafe()`, and `_get_user()` are removed. Read a user past row scoping with `loadUserAsSystem(uuid, reason, opts?)`: it goes through the application's user model, takes a uuid only, and answers `undefined` instead of throwing when there is none. For a login, email or numeric id, use `runAsSystem(reason, () => getUser(identifier))`. Replace `_get_user(x)` with `getUser(x)`, which also populates `Metadata`.

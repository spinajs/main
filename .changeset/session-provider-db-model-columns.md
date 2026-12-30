---
"@spinajs/session-provider-db": major
---

The `DbSession` model describes the `user_sessions` table as it is. An application that takes its model columns from the manifest (`db.Models.Source: 'manifest'`) did not start with `db.StrictTableCheck`, because the model declared `ExpirationSet`, which is no column; and it could not save a session that never expires, because `Expiration` was declared as required.

Migration:

- `DbSession.Expiration` is `DateTime | null`: `row.Expiration.toMillis()` becomes `row.Expiration?.toMillis()`. `null` means that the session never expires.
- `DbSession.ExpirationSet` is removed. Only the store's own reads set it; a query of yours can use `whereNotNull('Expiration')`.
- `DbSession.CreatedAt` is a plain date column. `DbSessionStore.save()` of a session that is already stored now writes its `Creation`, as the other session stores do. Pass the original `Creation` when you save a stored session again: the maximum lifetime counts from it, and a `UserSession` built without one starts now. Code that creates `DbSession` rows itself has to set `CreatedAt`; the ORM no longer fills it.

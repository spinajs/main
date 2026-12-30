---
"@spinajs/session-provider-db": major
---

`deleteBySubject()`, `deleteByExternalKey()` and `deleteByTenant()` of `DbSessionStore` run two `DELETE` statements and no longer load the sessions first, so ending the sessions of a large tenant does not read them into memory. The conditions are query scopes of the model: `DbSession.query().ofSubject(key).live(DateTime.now())`, also `passed(now)` and `pendingForever()`.

Migration:

- An override of the protected `matching()` changes only `listBySubject()`. To end more sessions in a revocation, override `deleteBySubject()`: call `super.deleteBySubject()` and add your own `DELETE`.
- An override of `toSession()` no longer changes the count of a revocation.
- The returned count is made by the database. A damaged row, for example with an `Expiration` that is no date, is deleted as before but can now be counted as live.

---
"@spinajs/authn-token": patch
"@spinajs/users-http": patch
---

Select the full row explicitly where a static `Model.where()` / `Model.select()` query adds a column: the token lookup by hash with its owner's Uuid, and the admin user list with each user's `user:niceName` metadata. Both now call `select('*')` first, as `Model.where()` and `Model.select()` no longer start the column list with `*`.

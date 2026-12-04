---
"@spinajs/users": patch
---

`create()` inserts the account, and on a failure deletes it again, through the user model the application registered as `RBAC_USER_MODEL` instead of the shipped `User`, so that model's history and write enforcement see the account's creation. Behaviour change for an application whose registered user model is an access-controlled resource: the insert now passes `authz-orm`'s write enforcement for that model; `create()` as `SYSTEM` or as an admin who may create users still succeeds. A `users.create` hook's `user` lists the registered model's columns.

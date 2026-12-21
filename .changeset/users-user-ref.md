---
"@spinajs/users": minor
"@spinajs/users-http": patch
---

`userRef(uuid)` is exported: it names a user by its Uuid as an authz subject (`{ type: 'user', id: uuid }`). users and users-http use it in place of their own `{ type: 'user', id }` literals; the private `userSubject()` of users-http is gone.

---
"@spinajs/users-http": minor
---

`GET /users/profile/:login` no longer answers a field of the user that the caller's `users:read` grant hides by its plain name. A role with `fields: { hide: ['Email'] }`, or `read: ['*', '!Email']`, still got the address there, because this answer holds the user under `User`; `GET /users` and `GET /users/:uuid` left it out. With a grant without a field set, a name in `authz.fields.neverRead` is now left out of `User` too. `AdditionalData` and a grant that lists `User.<field>` work as before. No configuration change is needed.

---
"@spinajs/users-http": major
---

`GET /users/profile/:login` finds a user by login only when the caller's `users:read` grant reads `User.Login`, and by email address only when it reads `User.Email`; the profile answers the user's fields under `User`. A field the grant hides by its plain name, as in `fields: { hide: ['Email'] }`, does not find a user either. Otherwise it answers as for a missing user. Before, the answer told a role that may not read addresses whether an account has one. A look-up by uuid, and a grant without a field set, work as before. Breaking: when a role with a field set opens profiles by login or email, add `User.Login` or `User.Email` to its read fields, or use the uuid.

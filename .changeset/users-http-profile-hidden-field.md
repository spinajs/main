---
"@spinajs/users-http": major
---

`GET /users/profile/:login` finds a user by login or email only when the caller's `users:read` grant reads that field: `Login` or `User.Login`, `Email` or `User.Email`. Otherwise it answers as for a missing user. A look-up by uuid, and a grant without a field set, work as before. Breaking: when a role with a field set opens profiles by login or email, add that field to its read fields, or use the uuid.

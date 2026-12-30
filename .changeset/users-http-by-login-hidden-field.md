---
"@spinajs/users-http": major
---

`GET /users/byLogin/:login` answers `404` for every login when the caller's `users:read` grant does not read the field `Login`. A grant that reads `Login`, or has no field set, works as before. Breaking: when a role with a field set looks accounts up by login, add `Login` to its read fields.

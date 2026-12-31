---
"@spinajs/users-http": major
---

`GET /user/tokens/roles` and `GET /user/tokens/permissions` take `profile` as a declared `@Query()` argument with a schema (a string of 1 to 128 characters), so `@spinajs/http` checks it as it checks every other argument.

Breaking:

- A bad `profile` still answers `400`, but the body is the one of every other validation error (`title: 'Validation Failed'`) instead of `Invalid Argument` with `profile must be one role name of 1 to 128 characters`. It is checked before the token routes answer `404` for a missing `TokenService`.
- A subclass of `UserController` that overrides or calls `tokenRoles()` or `tokenPermissions()` gets the profile instead of the request: `tokenRoles(caller, profile?: string)`, not `tokenRoles(caller, req)`.

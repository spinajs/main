---
"@spinajs/users-http": major
---

The admin routes that ask for a recent login or the password do it with `@FreshCredentials()` of `@spinajs/authn-http`, and `PATCH /users/:uuid`, where only some changes need it, with the service `FreshAuthentication`. The password leaves the body before the action runs.

- Breaking: the actions take other parameters, for a class that extends `Users` or `Security` and overrides one of them. `deactivateUser`, `banUser`, `revokeSession`, `removeUser` and `inviteUser` lost the request and got the credentials as the last one, `updateUser` takes the client and the context. An override that declares its own parameters takes `@FreshCredentials()` too: another decorator at its position replaces it, and the route then asks for no recent login. One that replaces only the body keeps it.
- `POST /users/:uuid/invite` asks for the recent login before it answers 404 for a `PasswordService` that hands out no links.

---
"@spinajs/users-http": major
---

The admin routes that ask for a recent login or the password do it with `@FreshCredentials()` of `@spinajs/authn-http`, and `PATCH /users/:uuid`, where only some changes need it, with the service `FreshAuthentication`. The password leaves the body before the action runs.

- Breaking: the actions take other parameters, for a class that extends `Users` or `Security` and overrides one of them. `deactivateUser`, `banUser`, `revokeSession`, `removeUser` and `inviteUser` lost the request and got the credentials as the last one, `updateUser` takes the client and the context.
- A caller that is no signed-in user now hears 403 `session_required` from these routes, before a 403 without a code.
- `POST /users/:uuid/invite` asks for the recent login before it answers 404 for a `PasswordService` that hands out no links.

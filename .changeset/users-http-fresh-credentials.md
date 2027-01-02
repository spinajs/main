---
"@spinajs/users-http": major
---

The admin routes that ask for a recent login or the password do it with `@FreshCredentials()` of `@spinajs/authn-http`, and `PATCH /users/:uuid`, where only some changes need it, with the service `FreshAuthentication`. The password leaves the body before the action runs.

- Breaking: the actions take other parameters, for a class that extends `Users` or `Security` and overrides one of them. `deactivateUser`, `banUser`, `revokeSession`, `removeUser` and `inviteUser` lost the request and got the credentials as the last one, `updateUser` takes the client and the context. An override that declares its own parameters takes `@FreshCredentials()` too: another decorator at its position replaces it, and the route then asks for no recent login. One that replaces only the body keeps it.
- A caller that is no signed-in user is refused by the fresh login now, where it got a 403 without a code: a service principal of `@spinajs/authz-http` hears 401 `unauthenticated`, as on the session routes, and any other caller without a session 403 `session_required`. `PATCH /users/:uuid` answers as before.
- `POST /users/:uuid/invite` asks for the recent login before it answers 404 for a `PasswordService` that hands out no links.

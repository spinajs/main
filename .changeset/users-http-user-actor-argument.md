---
"@spinajs/users-http": major
---

The admin routes that act in the name of a person take their caller with the new argument `@UserActor()`: the principal of the signed-in user, or a refusal before the action and before any password is verified. It is exported for the controllers of an application.

- Breaking: a caller that did not sign in, a service principal of `@spinajs/authz-http` included, hears 401 `unauthenticated` where it got a 403 without a code. This is `GET /users/roles`, `POST /users`, `PATCH /users/:uuid`, `DELETE /users/:uuid`, `POST /users/:uuid/invite`, and the deactivate and ban routes. The session routes already answered so. An agent acting for a user still hears 403.
- Breaking: the actions of these routes, `listSessions` and `revokeSession` no longer check their first parameter. An override that declares its own parameters takes `@UserActor()` there: with `@CurrentPrincipal()` a service principal reaches the action.

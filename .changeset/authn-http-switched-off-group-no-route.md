---
"@spinajs/authn-http": major
---

A route group that is switched off (no `RoleSource`, no `ImpersonationGuard`, no `TokenService`, ...) now answers as a path no route serves, with the app's `NotFoundMiddleware` answer. Only the four routes that ask on each request, registration and the admin routes for the password, MFA and token reset, answer the default 404 with their route pattern in the `instance` of the problem body. Before, `GET` and `POST` answered 404 with a detail naming the missing service (`role switch is off: no RoleSource is registered`) and `error: "not_found"`, so an anonymous caller could tell which optional features were installed and which service was missing. The status of a switched-off route stays 404.

`major`: 3.x documented `404 { "error": "not_found", "message": "..." }` for a switched-off group.

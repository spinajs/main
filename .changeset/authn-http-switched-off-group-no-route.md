---
"@spinajs/authn-http": major
---

A route group that is switched off (no `RoleSource`, no `ImpersonationGuard`, no `TokenService`, ...) now answers its own methods as a path no route serves (the app's `NotFoundMiddleware` answer, before routing), except the problem body's `instance`, which names the route pattern; another method answers http's 405 with `Allow`. Before, `GET` and `POST` answered 404 with a detail naming the missing service (`role switch is off: no RoleSource is registered`) and `error: "not_found"`, and `OPTIONS` answered 200 with the route's methods, so an anonymous caller could tell which optional features were installed and switched off. The status of a switched-off route stays 404.

`major`: 3.x documented `404 { "error": "not_found", "message": "..." }` for a switched-off group.
